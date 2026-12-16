import {
  RemoteHostError,
  type SessionId,
  type NativeConversationReceipt,
} from "@yomni/contracts";
import type { RunExecutionClient } from "@yomni/plugin-sdk/run-execution";
import type { ConversationViewStore } from "./conversation-view";

type Receipt = Pick<NativeConversationReceipt, "runId">;
type Target = { id: SessionId; projectId?: string };
type RunQuery = Pick<RunExecutionClient, "withScope">;

/** A response can be lost after the run and the user message have committed.
 * Recover only an exact receipt. Never call start again or compare message text. */
export async function findStartReceipt(
  runs: RunQuery,
  target: Target,
  submissionId: string,
): Promise<Receipt | undefined> {
  const scope = {
    sessionId: target.id,
    ...(target.projectId ? { projectId: target.projectId } : {}),
  };
  const results = await runs.withScope(scope).list();
  const matches = results.filter(
    (run) =>
      run.sessionId === target.id &&
      run.projectId === target.projectId &&
      run.submissionId === submissionId,
  );
  const match = matches[0];
  if (matches.length === 1 && match?.runId && match.startMessageId)
    return { runId: match.runId };
}

/** The journal may confirm a send before its IPC response arrives. Keep the
 * first positive acknowledgement even if the user starts another turn. */
export async function observeRunStart(
  request: Promise<Receipt>,
  options: {
    view: Pick<ConversationViewStore, "subscribe" | "getSnapshot">;
    runs: RunQuery;
    target: Target;
    submissionId: string;
    changes: Set<(sessionId: SessionId) => void>;
    lookupFailed(error: unknown): void;
    recovered(): void;
    rejected(error: unknown): Error;
  },
): Promise<Receipt> {
  const { view, runs, target, submissionId, changes } = options;
  let confirmed: Receipt | undefined;
  let confirm!: (run: Receipt) => void;
  const recorded = new Promise<Receipt>((resolve) => {
    confirm = resolve;
  });
  const accept = (receipt: Receipt) => {
    if (confirmed) return;
    confirmed = receipt;
    confirm(receipt);
  };
  const observe = () => {
    const current = view.getSnapshot().active;
    const run = current?.run;
    if (
      !confirmed &&
      current?.id === target.id &&
      current.projectId === target.projectId &&
      run?.submissionId === submissionId &&
      run.status !== "starting" &&
      run.startMessageId &&
      run.runId
    ) {
      accept({ runId: run.runId });
    }
  };
  const lookup = () =>
    findStartReceipt(runs, target, submissionId).catch(options.lookupFailed);
  // The very first message has no selected view until the send settles. Use
  // the same batched change feed, querying only the affected session.
  let checking = false;
  let dirty = false;
  const changed = async (id: SessionId) => {
    if (target.id !== id || confirmed || view.getSnapshot().active?.id === id)
      return;
    dirty = true;
    if (checking) return;
    checking = true;
    try {
      while (dirty && !confirmed && changes.has(changed)) {
        dirty = false;
        const receipt = await lookup();
        if (receipt && changes.has(changed)) accept(receipt);
      }
    } finally {
      checking = false;
    }
  };
  const stop = view.subscribe(observe);
  changes.add(changed);
  try {
    observe();
    const response = request.catch(async (cause: unknown) => {
      const receipt = confirmed ?? (await lookup());
      // A journal update can also arrive while the scoped lookup is running.
      const accepted = confirmed ?? receipt;
      if (!accepted) throw options.rejected(cause);
      options.recovered();
      return accepted;
    });
    return await Promise.race([recorded, response]);
  } finally {
    stop();
    changes.delete(changed);
  }
}

export function runStartErrorKey(error: unknown) {
  if (error instanceof RemoteHostError) {
    switch (error.code) {
      case "MODEL_UNAVAILABLE":
        return "queue.chooseModel";
      case "ATTACHMENT_UNAVAILABLE":
      case "UNSUPPORTED_ATTACHMENT":
      case "VISION_UNAVAILABLE":
        return "conversation.startAttachmentUnavailable";
      case "CONFLICT":
        return error.source === "run-hook"
          ? "conversation.startHookRefused"
          : "conversation.startConflict";
    }
  }
  return "conversation.startUnconfirmed";
}
