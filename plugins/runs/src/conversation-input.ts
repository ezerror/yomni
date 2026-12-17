import { createHash } from "node:crypto";
import { toolImageName } from "./cli-tool-images";
import { z } from "zod";
import type {
  ConversationRunSnapshot,
  ConversationRunInteraction,
  ServiceCallContext,
  SessionId,
  RunId,
  ConversationRunAttachment,
} from "@yomni/contracts";
import type { AgentToolsApprovalSnapshot } from "@yomni/contracts/agent-tools";
import type { ConversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import type { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import type { RunService } from "./run-service";
import { readJson, writeJson } from "./atomic-json";
import { HostError } from "./host-error";
import { CONVERSATION_INPUT_BUSY, reportedModelConnectionError } from "@yomni/contracts";
import type { SubmittedRunStatus } from "@yomni/contracts";

function busyInput() {
  return new Error(`${CONVERSATION_INPUT_BUSY}: Conversation is busy. Wait for its current run.`);
}

function redactHistory(text: string): string {
  return text.replace(
    /\b(?:sk|ghp|github_pat)[-_][a-zA-Z0-9_-]{16,}|\bBearer\s+\S{16,}|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,
    "[REDACTED]",
  );
}

export const RUN_EXECUTE = "yomni.runs.execute";
export const RUN_OBSERVE = "yomni.runs.read";
export const RUN_RESPOND = "yomni.runs.interact";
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
      "ultra",
      "default",
    ]),
    harness: z.string().min(1).max(200).optional(),
    fastMode: z.boolean().optional(),
    cliReasoning: z.string().optional(),
  })
  .strict();
const start = z
  .object({
    sessionId: z.string().uuid(),
    content: z.string(),
    selection,
    executor: z
      .object({ source: z.string().min(1), id: z.string().min(1) })
      .strict()
      .optional(),
    idempotencyKey: z.string().min(1),
    attachments: z
      .array(
        z
          .object({
            name: z.string().min(1),
            mimeType: z.string().optional(),
            bytes: z.array(z.number().int().min(0).max(255)),
          })
          .strict(),
      )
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
  projectId?: string;
  sessionId: string;
  fingerprint: string;
  runId?: string;
  createdAt: string;
}
export interface ConversationRunsPorts {
  conversations: Pick<ConversationWorkflowClient, "get">;
  attachments: Pick<
    AttachmentClient,
    "uploadMany" | "remove" | "get" | "bytes"
  >;
  runs(): Pick<RunService, "start" | "list" | "cancel" | "isSessionBusy">;
  approvals(): {
    list(): Promise<AgentToolsApprovalSnapshot["pending"]>;
    resolve(id: string, allow: boolean): Promise<void>;
  };
  models(projectId?: string): Promise<
    readonly {
      profileId: string;
      name: string;
      models: readonly string[];
      efforts?: Readonly<Record<string, readonly string[]>>;
    }[]
  >;
  executors?(
    projectId: string | undefined,
    signal: AbortSignal,
  ): Promise<unknown>;
  receiptPath: string;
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
  private inFlight = new Map<string, {
    fingerprint: string;
    result: Promise<{ runId: string }>;
  }>();
  private activeRuns = new Map<string, { receipt: Receipt; release(): void }>();
  private closed = false;
  constructor(private readonly ports: ConversationRunsPorts) {}
  async initialize() {
    this.closed = false;
    this.receipts = await readJson<Receipt[]>(this.ports.receiptPath, []);
  }
  private track(receipt: Receipt, context: ServiceCallContext) {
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
    const lifetimes = [
      context.ownerSignal,
      context.authorizationSignal,
      context.callerAuthority?.signal,
    ].filter((signal): signal is AbortSignal => !!signal);
    const signal = lifetimes.length ? AbortSignal.any(lifetimes) : undefined;
    const revoke = () => {
      void Promise.resolve(this.ports.runs().cancel(runId as RunId)).catch(
        (error) => console.warn("Submitted run cancellation failed", error),
      );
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
    const cancellations: Promise<unknown>[] = [];
    for (const [runId, entry] of this.activeRuns) {
      entry.release();
      cancellations.push(
        Promise.resolve(this.ports.runs().cancel(runId as RunId)),
      );
    }
    this.activeRuns.clear();
    await Promise.allSettled([
      ...Array.from(this.inFlight.values(), entry => entry.result),
      ...cancellations,
      this.serial,
    ]);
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
    if (context.sessionId !== sessionId)
      throw new Error("Bound conversation required");
    const item = await this.ports.conversations.get(sessionId as SessionId);
    context.signal.throwIfAborted();
    if (
      !item ||
      item.deletedAt ||
      item.archived ||
      item.projectId !== context.projectId
    )
      throw new Error("Conversation unavailable in this scope");
    return item;
  }
  async options(context: ServiceCallContext) {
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
    const pending = this.inFlight.get(key);
    if ((previous && previous.fingerprint !== fingerprint) || (pending && pending.fingerprint !== fingerprint))
      throw new Error("Message identity was reused with different input");
    // The busy check may still be pending before the first durable receipt.
    // A matching caller must wait for the completion write as well.
    if (pending) return pending.result;
    if (previous?.runId) return { runId: previous.runId };
    if (previous)
      throw new Error(
        "Previous message submission is unresolved. Review its conversation before sending it again.",
      );
    const execute = async () => {
      if (await this.ports.runs().isSessionBusy(value.sessionId))
        throw busyInput();
      const receipt: Receipt = {
        key,
        owner: context.caller,
        ...(context.projectId ? { projectId: context.projectId } : {}),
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
      let uploaded: Awaited<ReturnType<AttachmentClient["uploadMany"]>> = [];
      let accepted = false;
      try {
        uploaded = value.attachments?.length
          ? await this.ports.attachments.uploadMany(
              value.attachments.map((file) => ({
                name: externalAttachmentName(file),
                bytes: Uint8Array.from(file.bytes),
              })),
            )
          : [];
        await this.conversation(value.sessionId, context);
        const result = await this.ports.runs().start({
          ...(context.callerAuthority?.permissionBudget ||
          context.callerAuthority?.readOnly
            ? {
                toolRestrictions: {
                  ...(context.callerAuthority.permissionBudget
                    ? {
                        permissionBudget:
                          context.callerAuthority.permissionBudget,
                      }
                    : {}),
                  ...(context.callerAuthority.readOnly
                    ? { readOnly: true }
                    : {}),
                },
              }
            : {}),
          sessionId: value.sessionId as SessionId,
          ...(context.projectId ? { projectId: context.projectId } : {}),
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
        this.track(receipt, context);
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
          await this.ports.runs().cancel(receipt.runId as RunId);
          this.release(receipt.runId);
        }
        if (!accepted) {
          this.receipts = this.receipts.filter((entry) => entry !== receipt);
          const cleanup = await Promise.allSettled([
            this.persist(),
            ...(uploaded.length
              ? [this.ports.attachments.remove(uploaded.map((file) => file.id))]
              : []),
          ]);
          for (const result of cleanup)
            if (result.status === "rejected")
              console.warn("External input rollback failed", result.reason);
          if (error instanceof HostError && error.code === "CONFLICT" && error.retryable &&
              cleanup.every((result) => result.status === "fulfilled")) throw busyInput();
        }
        throw error;
      }
    };
    const job = execute();
    this.inFlight.set(key, { fingerprint, result: job });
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
  async status(raw: unknown, context: ServiceCallContext): Promise<SubmittedRunStatus> {
    const { conversation, runId } = await this.owned(raw, context);
    const busy = await this.ports.runs().isSessionBusy(conversation.id);
    const run = busy ? conversation.run : (await this.conversation(conversation.id, context)).run;
    if (run?.runId !== runId) return { busy, outcome: "unknown" };
    if (run.status === "completed" || run.status === "failed" || run.status === "cancelled" || run.status === "interrupted") {
      const issue = run.status === "failed" ? reportedModelConnectionError(run.error) : undefined;
      this.release(runId);
      return { busy, outcome: run.status, ...(issue ? { modelIssue: issue } : {}) };
    }
    return { busy, outcome: busy ? "running" : "interrupted" };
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
          bytes: [...(await this.ports.attachments.bytes(file.id)).bytes],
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
        const nativeTools = new Set<string>();
        const addImage = (bytes: Uint8Array, mimeType: "image/png" | "image/jpeg") => {
          const identity = createHash("sha256").update(bytes).digest("hex");
          if (seen.has(identity)) return;
          seen.add(identity);
          attachments.push({
            name: toolImageName(seen.size, mimeType),
            mimeType,
            bytes: [...bytes],
          });
        };
        for (const message of conversation.messages.slice(first + 1, last + 1)) {
          if (message.role === "user" || (message.sourceRunId && message.sourceRunId !== runId))
            continue;
          for (const image of message.images ?? [])
            addImage(Buffer.from(image.data, "base64"), image.mimeType);
          // Question replies may also carry image attachments. Only return
          // output of a matching native tool call from this exact turn.
          if (message.sourceRunId !== runId) continue;
          if (message.role === "assistant") {
            for (const call of message.toolCalls ?? [])
              if (call.name.startsWith("cli.") && call.id.startsWith(runId + ":"))
                nativeTools.add(call.id);
          }
          if (message.role !== "tool" || message.outcome !== "completed" ||
              !message.toolCallId || !nativeTools.delete(message.toolCallId)) continue;
          for (const file of message.attachments ?? []) {
            if (file.mimeType !== "image/png" && file.mimeType !== "image/jpeg") continue;
            const { bytes, mimeType } = await this.ports.attachments.bytes(file.id);
            if (mimeType === file.mimeType) addImage(bytes, file.mimeType);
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
      ),
      ...(run.thinking ? { thinking: redactHistory(run.thinking) } : {}),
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
    await this.ports.runs().cancel(runId as RunId);
    this.release(runId);
  }
  async approvals(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<ConversationRunInteraction[]> {
    const { conversation, runId } = await this.owned(raw, context);
    if (conversation.run?.runId !== runId) return [];
    return (await this.ports.approvals().list())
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
        id: z.string().min(1),
        value: z.union([z.boolean(), z.string(), z.null()]),
      })
      .parse(raw);
    const { conversation, runId } = await this.owned(
      {
        sessionId: value.sessionId,
        ...(value.runId ? { runId: value.runId } : {}),
      },
      context,
    );
    const approval = (await this.ports.approvals().list()).find(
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
