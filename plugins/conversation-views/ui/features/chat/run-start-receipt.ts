import { isConversationHostError } from "./conversation-host-error";
import {
  type SessionId,
  type NativeConversationReceipt,
} from "@yomni/contracts";
import type { RunExecutionClient } from "@yomni/plugin-sdk/run-execution";
import { createConversationView, type ConversationViewStore } from "./conversation-view";

type Receipt = Pick<NativeConversationReceipt, "runId">;
type Target = { id: SessionId; projectId?: string };
type RunQuery = Pick<RunExecutionClient, "withScope">;

type Started = { sessionId: string; runId: string };

export class RefusedStart extends Error {}

export class UnconfirmedStart extends Error {
  constructor(message: string, readonly late?: Promise<Started>) {
    super(message);
  }
}

// The operation has already crossed the submission boundary. Return control
// without retrying it or treating a lack of evidence as a definitive refusal.
export async function confirmSubmittedStart(
  submitted: Promise<Started>,
  warning: string,
  expired: () => void,
): Promise<Started> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new UnconfirmedStart(warning, submitted));
      expired();
    }, 30_000);
  });
  try {
    return await Promise.race([submitted, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** A response can be lost after the run and the user message have committed.
 * Recover only an exact receipt. Never call start again or compare message text. */
export async function findStartReceipt(
  runs: RunQuery,
  target: Target,
  submissionId: string,
  onStarting?: (runId: Receipt["runId"]) => void,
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
  if (matches.length !== 1 || !match?.runId || !match.startMessageId) return;
  if (match.status === "starting") {
    onStarting?.(match.runId);
    return;
  }
  return { runId: match.runId };
}

type Published = ReturnType<ConversationViewStore["getSnapshot"]>["active"];

function publishedReceipt(current: Published, target: Target, submissionId: string): Receipt | undefined {
  const run = current?.run;
  if (current?.id === target.id && current.projectId === target.projectId &&
      run?.submissionId === submissionId && run.status !== "starting" &&
      run.startMessageId && run.runId) return { runId: run.runId };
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
    signal?: AbortSignal;
    waitForActivation?: boolean;
    lookupFailed(error: unknown): void;
    recovered(): void;
    rejected(error: unknown): Error;
  },
): Promise<Receipt> {
  const { view, runs, target, submissionId, changes, signal } = options;
  let confirmed: Receipt | undefined;
  let activating: Receipt["runId"] | undefined;
  const { promise: recorded, resolve: confirm, reject } = Promise.withResolvers<Receipt>();
  const accept = (receipt: Receipt) => {
    if (confirmed || (activating && activating !== receipt.runId)) return;
    confirmed = receipt;
    confirm(receipt);
  };
  const observe = () => {
    const receipt = publishedReceipt(view.getSnapshot().active, target, submissionId);
    if (receipt) accept(receipt);
  };
  const lookup = (onStarting?: (runId: Receipt["runId"]) => void) =>
    findStartReceipt(runs, target, submissionId, onStarting).catch(options.lookupFailed);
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
  const detach = () => {
    if (changes.delete(changed)) stop();
    signal?.removeEventListener("abort", abort);
  };
  const abort = () => {
    detach();
    reject(signal?.reason);
  };
  changes.add(changed);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) abort();
    else observe();
    const response = request.catch(async (cause: unknown) => {
      if (signal?.aborted) throw signal.reason;
      // A lost response can outrun activation. If the live run already owns
      // this submission, keep the existing observer until activation or
      // disposal. The caller's deadline still releases the composer.
      const canWait = signal && options.waitForActivation &&
        runStartErrorKey(cause) === "conversation.startUnconfirmed";
      const receipt = confirmed ?? (await lookup(canWait ? id => { activating = id; } : undefined));
      if (signal?.aborted) throw signal.reason;
      // A journal update can also arrive while the scoped lookup is running.
      const accepted = confirmed ?? receipt ?? (activating ? await recorded : undefined);
      if (!accepted) throw options.rejected(cause);
      options.recovered();
      return accepted;
    });
    return await Promise.race([recorded, response]);
  } finally {
    detach();
  }
}

export function runStartErrorKey(error: unknown) {
  if (isConversationHostError(error)) {
    switch (error.code) {
      case "INVALID_STATE":
        if (error.source === "run-submission-storage") return "conversation.startStorageUnavailable";
        break;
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

/** Resuming uses a system continuation, not a user message. Apply the same
 * delivery boundary as Send without consuming or restaging the composer. */
export function beginContinuation(
  runs: Pick<RunExecutionClient, "start" | "withScope">,
  target: Target,
  resumeRunId: import("@yomni/contracts").RunId,
  selection: import("@yomni/contracts").ModelSelection,
  labels: (key: string) => string,
  report: (stage: "timeout" | "recovered" | "late" | "lookup" | "refused" | "unconfirmed", cause?: unknown) => void,
) {
  const submissionId = crypto.randomUUID();
  const warning = labels("conversation.resumeUnconfirmed");
  const view = createConversationView();
  const controller = new AbortController();
  let overdue = false;
  // The start reply can disappear while the exact run still says "starting".
  // Only the current chat may finish this passive, timer-free observation.
  let awaiting: PromiseWithResolvers<Started> | undefined;
  const request = Promise.resolve().then(() => {
    controller.signal.throwIfAborted();
    return runs.start({
      ...(target.projectId ? { projectId: target.projectId } : {}),
      sessionId: target.id, submissionId, resumeRunId, executionMode: "default",
      content: "", selection,
    });
  });
  const submitted = observeRunStart(request, {
    target, submissionId, runs, view, changes: new Set(), signal: controller.signal,
    lookupFailed: cause => report("lookup", cause),
    recovered: () => report("recovered"),
    rejected(cause) {
      const key = runStartErrorKey(cause);
      if (key === "conversation.startUnconfirmed") {
        report("unconfirmed", cause);
        awaiting = Promise.withResolvers<Started>();
        // The caller may already have left the chat when detach rejects it.
        void awaiting.promise.catch(() => {});
        return new UnconfirmedStart(warning, awaiting.promise);
      }
      report("refused", cause);
      return new RefusedStart(labels(key));
    },
  }).then(({ runId }) => {
    if (overdue) report("late");
    return { sessionId: target.id, runId };
  });
  return {
    submissionId, resumeRunId,
    publish(active: Published) {
      if (controller.signal.aborted) return;
      view.publish(active, false, false);
      if (!awaiting) return;
      const receipt = publishedReceipt(active, target, submissionId);
      if (!receipt || receipt.runId === resumeRunId) return;
      awaiting.resolve({ sessionId: target.id, runId: receipt.runId });
      awaiting = undefined;
      report("late");
    },
    detach() {
      controller.abort(new UnconfirmedStart(warning));
      awaiting?.reject(controller.signal.reason);
      awaiting = undefined;
    },
    result: confirmSubmittedStart(submitted, warning, () => {
      overdue = true;
      report("timeout");
    }),
  };
}
