import type { PluginContext } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { AsyncResource } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { AttachmentClient, type Attachment } from "@yomni/plugin-sdk/attachments";
import { NotificationPendingClient } from "@yomni/plugin-sdk/notifications";
import { RunToolWaitClient } from "@yomni/plugin-sdk/run-state";

import { normalizeQuestion, type Question, type BatchQuestion, type Answer } from "../shared/question";
export { normalizeQuestion, type Question, type BatchQuestion, type Answer } from "../shared/question";
interface QuestionDraft {
  questionId: string;
  selectedIds: string[];
  otherText?: string;
  attachments?: Attachment[];
  skipped?: boolean;
}
interface Pending {
  question: Question;
  context: ToolContext;
  description?: string;
  relayAnswers: Record<string, unknown>;
  files: Map<string, Attachment[]>;
  drafts: Map<string, QuestionDraft>;
  decide?(answer: Answer): Promise<void>;
  finish(answer: Answer): void;
}
/** Only UI actions can settle these promises; model arguments never contain answers. */
export class Questions {
  private readonly listeners = new Set<() => void>();
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private changed() {
    for (const listener of this.listeners) listener();
  }
  private notificationKey(context: ToolContext) {
    return `question:${createHash("sha256")
      .update(
        JSON.stringify([
          context.projectId,
          context.sessionId,
          context.runId,
          context.toolCallId,
        ]),
      )
      .digest("hex")}`;
  }
  requests(): import("@yomni/contracts/notifications-entry").NotificationRequestItem[] {
    return [...this.pending.values()]
      .filter((item) => !item.context.signal.aborted)
      .map((item) => ({
        projectId: item.context.projectId,
        sessionId: item.context.sessionId,
        input: {
          key: this.notificationKey(item.context),
          kind: "question" as const,
          title: "Your answer is needed",
          body: item.question.questions
            .map((question) => question.title)
            .join("\n")
            .slice(0, 4000),
          pending: true,
          target: {
            type: "conversation" as const,
            sessionId: item.context.sessionId,
          },
          request: {
            id: item.context.toolCallId!,
            runId: item.context.runId,
            questions: item.question.questions,
          },
        },
      }));
  }
  respondRequest(
    raw: unknown,
    scope: import("@yomni/contracts").ServiceCallContext,
  ) {
    const value =
      raw as import("@yomni/contracts/notifications-entry").NotificationRequestResponse;
    scope.signal.throwIfAborted();
    const item = [...this.pending.values()].find(
      (item) =>
        item.context.toolCallId === value?.id &&
        item.context.runId === value.runId &&
        item.context.projectId === scope.projectId &&
        item.context.sessionId === scope.sessionId,
    );
    if (!item || !["string", "object"].includes(typeof value.value))
      throw new Error("Question is no longer pending");
    return this.respond(
      value.id,
      typeof value.value === "string" ? value.value : undefined,
      item.context,
      value.value === null,
    );
  }
  private readonly notificationOperation = AsyncResource.bind(
    <T>(operation: () => T) => operation(),
  );
  private pending = new Map<string, Pending>();
  private finished = new Map<string, { question: Question; answer: Answer }>();
  constructor(private host: PluginContext) {}
  private attachmentClient(context: ToolContext) {
    return new AttachmentClient({
      imports: this.host.services?.attachmentImports,
      content: this.host.services?.attachmentContent,
    }, {...(context.projectId ? {projectId:context.projectId} : {}), sessionId:context.sessionId, signal:this.host.signal});
  }
  async pickFiles(draftId: string, pick: () => Promise<unknown>): Promise<Attachment[]> {
    const item = [...this.pending.values()].find(entry => entry.files.has(draftId));
    if (!item || item.context.signal.aborted) throw new Error("This question has ended.");
    const paths = await pick();
    if (paths === null || (Array.isArray(paths) && !paths.length)) return [];
    if (!Array.isArray(paths) || !paths.every(path => typeof path === "string"))
      throw new Error("Select files to attach.");
    if (!this.pending.has(this.key(item.context.toolCallId!, item.context))) throw new Error("This question has ended.");
    const client = this.attachmentClient(item.context);
    const added = await client.importFiles(paths);
    if (item.context.signal.aborted || !this.pending.has(this.key(item.context.toolCallId!,item.context))) {
      await client.remove(added.map(file=>file.id));
      throw new Error("This question has ended.");
    }
    item.files.get(draftId)!.push(...added);
    const questionId = item.question.questions.find(q => q.attachmentDraftId === draftId)!.id;
    const existing = item.drafts.get(draftId);
    item.drafts.set(draftId, {...existing, questionId, selectedIds: existing?.selectedIds ?? [], skipped:false,
      attachments: [...(existing?.attachments ?? []), ...added]});
    return added;
  }
  draft(draftId: string, value?: unknown): QuestionDraft | null {
    const item = [...this.pending.values()].find(entry => entry.files.has(draftId));
    if (!item || item.context.signal.aborted) throw new Error("This question has ended.");
    if (value === undefined) return item.drafts.get(draftId) ?? null;
    const q = item.question.questions.find(entry => entry.attachmentDraftId === draftId)!;
    const answer = this.responseFor(item, q, value, true);
    const draft = {questionId:q.id, selectedIds:answer.selectedIds, otherText:answer.otherText,
      skipped:answer.skipped, ...(answer.attachments?.length ? {attachments:answer.attachments}: {})};
    item.drafts.set(draftId,draft);
    return draft;
  }
  private key(
    callId: string,
    context: {
      projectId?: string | undefined;
      sessionId: string;
      runId: string;
    },
  ) {
    return JSON.stringify([
      context.projectId,
      context.sessionId,
      context.runId,
      callId,
    ]);
  }
  presentationContext(callId: string, context: ToolContext): ToolContext {
    // Legacy host-bound UI commands carry the surface identity instead of the run.
    // Restored questions always use the real run supplied by the tool slot.
    if (context.runId !== "user-interface") return context;
    const matches = [...this.pending.values()].filter(
      (item) =>
        item.context.projectId === context.projectId &&
        item.context.sessionId === context.sessionId &&
        item.context.toolCallId === callId &&
        !item.context.signal.aborted,
    );
    const item = matches.length === 1 ? matches[0] : undefined;
    return item && !item.decide
      ? { ...context, runId: item.context.runId }
      : context;
  }
  snapshot(
    callId: string,
    context: ToolContext,
  ): { question: Question; answer?: Answer } | undefined {
    const key = this.key(callId, context);
    const item = this.pending.get(key);
    return item ? { question: item.question } : this.finished.get(key);
  }
  async ask(
    raw: unknown,
    context: ToolContext,
    description?: string,
  ): Promise<Answer> {
    const question = normalizeQuestion(raw);
    const signal = AbortSignal.any([context.signal, this.host.signal]);
    signal.throwIfAborted();
    if (!context.toolCallId) throw new Error("Host tool call ID required");
    const key = this.key(context.toolCallId, context);
    if (
      this.pending.size >= 8 ||
      this.pending.has(key) ||
      this.finished.has(key)
    )
      throw new Error("Question already exists or capacity reached");
    const binding = this.host.services?.runToolWait;
    const waitClient = binding ? new RunToolWaitClient(binding) : undefined;
    const scope = {
      signal,
      sessionId: context.sessionId,
      ...(context.projectId ? { projectId: context.projectId } : {}),
    };
    const wait =
      waitClient &&
      (await waitClient.park(
        {
          sessionId: context.sessionId,
          runId: context.runId,
          callId: context.toolCallId,
          kind: "question",
          tool: "ask_user_question",
          toolOwner: this.host.pluginId,
          fingerprint: createHash("sha256")
            .update(JSON.stringify(question))
            .digest("hex"),
          ...(context.workspacePath
            ? { workspacePath: context.workspacePath }
            : {}),
        },
        scope,
      ));
    signal.throwIfAborted();
    if (this.pending.has(key) || this.finished.has(key))
      throw new Error("Question already exists in this run");
    const files = new Map<string, Attachment[]>();
    if (this.host.services?.attachmentImports && this.host.services?.attachmentContent &&
      this.host.grantedPermissions.has("yomni.fs.read") && this.host.grantedPermissions.has("yomni.fs.write")) {
      for (const entry of question.questions) if (entry.freeText || entry.allowOther) {
        entry.attachmentDraftId = randomUUID();
        files.set(entry.attachmentDraftId, []);
      }
    }
    let activity: { close(): Promise<void> } | undefined;
    const notifications = this.host.services?.notificationPending;
    let settled = false;
    return new Promise((resolve) => {
      const finish = (answer: Answer) => {
        if (!this.pending.delete(key)) return;
        settled = true;
        const used = new Set(answer.responses.flatMap(r=>r.attachments?.map(f=>f.id) ?? []));
        const discarded = [...files.values()].flat().filter(f=>!used.has(f.id));
        if (discarded.length) void this.notificationOperation(() =>
          this.attachmentClient(context).remove(discarded.map(f=>f.id))).catch(error=>console.warn("Question draft cleanup failed",error));
        if (activity) void activity.close();
        signal.removeEventListener("abort", cancelled);
        if (this.finished.size >= 32)
          this.finished.delete(this.finished.keys().next().value!);
        this.finished.set(key, { question, answer });
        this.host.invalidateUi?.(context.sessionId);
        this.changed();
        resolve(answer);
      };
      const cancelled = () => finish(this.cancelled(question));
      this.pending.set(key, {
        question,
        finish,
        context,
        relayAnswers: {},
        files,
        drafts: new Map(),
        ...(wait && waitClient
          ? {
              decide: async (answer: Answer) => {
                if (
                  !(await waitClient.decide(
                    wait,
                    { type: "answer", answer, ...(answer.responses.some(r=>r.attachments?.length) ? {attachments:answer.responses.flatMap(r=>r.attachments??[])} : {}) },
                    scope,
                  ))
                )
                  throw new Error("Question is no longer pending in this run");
                finish(answer);
              },
            }
          : {}),
        ...(description ? { description } : {}),
      });
      signal.addEventListener("abort", cancelled, { once: true });
      this.host.invalidateUi?.(context.sessionId);
      this.changed();
      if (signal.aborted) cancelled();
      if (!settled && notifications)
        void this.notificationOperation(() =>
          new NotificationPendingClient(notifications, {
            signal,
            ...(context.projectId ? { projectId: context.projectId } : {}),
            sessionId: context.sessionId,
          }).open({
            key: this.notificationKey(context),
            kind: "question",
            request: {
              id: context.toolCallId!,
              runId: context.runId,
              questions: question.questions,
            },
            title: "Your answer is needed",
            body: question.questions
              .map((item) => item.title)
              .join("\n")
              .slice(0, 4000),
            level: "info",
            pending: true,
            target: { type: "conversation", sessionId: context.sessionId },
          }),
        )
          .then((item) => {
            activity = item;
            if (settled) return item.close();
          })
          .catch((error) =>
            console.warn("Question notification failed", error),
          );
    });
  }
  /** A declared service exposes each outstanding question using the original run scope. */
  relayList(
    projectId: string | undefined,
    sessionId: string,
    runId: string,
  ): import("@yomni/contracts").ConversationRunInteraction[] {
    return [...this.pending.values()]
      .filter(
        (item) =>
          item.context.projectId === projectId &&
          item.context.sessionId === sessionId &&
          item.context.runId === runId &&
          !item.context.signal.aborted,
      )
      .flatMap((item) =>
        item.question.questions
          .filter((question) => !item.relayAnswers[question.id])
          .map((question) => ({
            id: JSON.stringify([item.context.toolCallId, question.id]),
            kind: "question" as const,
            title: question.title,
            ...(item.description ? { description: item.description } : {}),
            ...(question.options.length
              ? {
                  choices: question.options.map(({ id, title }) => ({
                    id,
                    title,
                  })),
                }
              : {}),
            questions: [question],
          })),
      );
  }
  relayRespond(
    projectId: string | undefined,
    sessionId: string,
    runId: string,
    id: string,
    value: boolean | string | null,
    signal: AbortSignal,
  ): void | Promise<void> {
    signal.throwIfAborted();
    const [callId, questionId] = JSON.parse(id) as [string, string];
    const item = this.pending.get(
      this.key(callId, { projectId, sessionId, runId }),
    );
    if (!item || item.context.runId !== runId || item.context.signal.aborted)
      throw new Error("Question is no longer pending in this run");
    const question = item.question.questions.find(
      (entry) => entry.id === questionId,
    );
    if (!question || item.relayAnswers[questionId])
      throw new Error("Question is no longer pending");
    if (value === null || value === false || value === "reject") {
      return this.respond(callId, undefined, item.context, true);
    }
    // Full structured answers remain available for multiselect or richer clients.
    if (typeof value === "string" && value.trim().startsWith("{")) {
      const parsed = JSON.parse(value) as { answers?: unknown };
      if (parsed.answers && typeof parsed.answers === "object" && !Array.isArray(parsed.answers)) {
        const batch = parsed.answers as Record<string, unknown>;
        if (Object.keys(batch).length !== 1 || !(questionId in batch))
          return this.respond(callId, value, item.context);
        this.responseFor(item, question, batch[questionId]);
        const answers = { ...item.relayAnswers, [questionId]: batch[questionId] };
        if (Object.keys(answers).length === item.question.questions.length)
          return this.respond(callId, JSON.stringify({answers}), item.context);
        item.relayAnswers = answers;
        this.changed();
        return;
      }
    }
    const text =
      value === true ? (question.options[0]?.id ?? "") : String(value);
    const ids = text.split(/[,\s]+/).filter(Boolean);
    const selected =
      ids.length > 0 &&
      ids.every((id) => question.options.some((option) => option.id === id));
    const answer = {
      questionId,
      selectedIds: selected ? ids : [],
      ...(selected ? {} : { otherText: text }),
    };
    const previous = item.relayAnswers;
    const answers = { ...previous, [questionId]: answer };
    // Validate partial selections now; the original response validator settles the batch.
    if (selected && !question.multiSelect && ids.length > 1)
      throw new Error("Choose one option");
    if (!selected && !question.allowOther && !question.freeText)
      throw new Error("Choose an available option");
    if (!text.trim() || text.length > 1000)
      throw new Error("Answer required, with at most 1000 characters");
    if (Object.keys(answers).length === item.question.questions.length)
      return this.respond(callId, JSON.stringify({ answers }), item.context);
    else item.relayAnswers = answers;
  }
  respond(
    callId: string,
    value: string | undefined,
    context: ToolContext,
    cancel = false,
  ) {
    context.signal.throwIfAborted();
    this.host.signal.throwIfAborted();
    const item = this.pending.get(this.key(callId, context));
    if (!item)
      throw new Error("Question is no longer pending in this conversation");
    if (cancel) {
      const answer = this.cancelled(item.question);
      return item.decide ? item.decide(answer) : item.finish(answer);
    }
    if (!value || value.length > 40000) throw new Error("Invalid answer");
    {
      const input = JSON.parse(value) as { answers?: Record<string, unknown> };
      if (
        !input?.answers ||
        typeof input.answers !== "object" ||
        Array.isArray(input.answers)
      )
        throw new Error("Invalid answers");
      const questions = item.question.questions;
      if (
        Object.keys(input.answers).length !== questions.length ||
        Object.keys(input.answers).some(
          (id) => !questions.some((q) => q.id === id),
        )
      )
        throw new Error("Answer every question or skip it");
      const responses = questions.map((q) => this.responseFor(item, q, input.answers![q.id]));
      const answer = {
        question: item.question.questions.map((q) => q.title).join("\n"),
        answered: responses.some((r) => !r.skipped),
        cancelled: false,
        selectedOptions: responses.flatMap((r) => r.selectedOptions),
        customAnswer: responses
          .map((r) => r.otherText)
          .filter(Boolean)
          .join("\n"),
        answers: responses.flatMap((r) => [
          ...r.selectedOptions,
          ...(r.otherText ? [r.otherText] : []),
        ]),
        responses,
      };
      return item.decide ? item.decide(answer) : item.finish(answer);
    }
  }
  private responseFor(item: Pending, q: BatchQuestion, value: unknown, draft = false): Answer["responses"][number] {
    const raw = value as {
          questionId?: unknown;
          selectedIds?: unknown;
          otherText?: unknown;
          skipped?: unknown;
          attachments?: unknown;
        };
        if (
          !raw ||
          raw.questionId !== q.id ||
          (raw.skipped !== undefined && typeof raw.skipped !== "boolean")
        )
          throw new Error("Invalid question answer");
        const selected = raw.selectedIds;
        if (
          !Array.isArray(selected) ||
          selected.some(
            (id) =>
              typeof id !== "string" || !q.options.some((o) => o.id === id),
          ) ||
          new Set(selected).size !== selected.length
        )
          throw new Error("Invalid selected options");
        if (!q.multiSelect && selected.length > 1)
          throw new Error("Choose one option");
        if (
          raw.otherText !== undefined &&
          (typeof raw.otherText !== "string" || raw.otherText.length > 1000)
        )
          throw new Error("Invalid custom answer");
        const text = ((raw.otherText ?? "") as string).trim();
        const requested = raw.attachments ?? [];
        if (!Array.isArray(requested)) throw new Error("Invalid answer attachments");
        const available = q.attachmentDraftId ? item.files.get(q.attachmentDraftId) : undefined;
        const attachments = requested.map(ref => {
          const file = available?.find(f=>f.id === ref?.id);
          if (!file) throw new Error("Choose an attachment added to this question.");
          return file;
        });
        if (new Set(attachments.map(f=>f.id)).size !== attachments.length)
          throw new Error("Duplicate answer attachment");
        if (text && !q.allowOther && !q.freeText)
          throw new Error("Custom answer not allowed");
        if (raw.skipped && (!q.skippable || selected.length || text || attachments.length))
          throw new Error(
            "Question cannot be skipped or skipped answer has content",
          );
        if (!draft && !raw.skipped && !selected.length && !text && !attachments.length)
          throw new Error("Answer required");
        return {
          questionId: q.id,
          question: q.title,
          selectedIds: selected as string[],
          selectedOptions: selected.map(
            (id) => q.options.find((o) => o.id === id)!.title,
          ),
          otherText: text,
          ...(attachments.length ? {attachments}:{}),
          skipped: raw.skipped === true,
        };
  }
  private cancelled(question: Question): Answer {
    return {
      question: question.questions.map((q) => q.title).join("\n"),
      answered: false,
      cancelled: true,
      selectedOptions: [],
      customAnswer: "",
      answers: [],
      responses: [],
    };
  }
}
