import {
  retractableCancelledInput,
  type ConversationWorkflowSnapshot,
} from "@yomni/contracts/conversation-workflow";
import type { RunId } from "@yomni/contracts";

/** Restore a durable draft before asking the history owner to consume its input. */
export async function retractEarlySend(options: {
  runId: RunId;
  requestCancellation(): Promise<unknown>;
  read(): Promise<ConversationWorkflowSnapshot | null>;
  stage(): (() => void) | undefined;
  consume(messageId: string): Promise<boolean>;
  current(): boolean;
  wait?(): Promise<void>;
}) {
  await options.requestCancellation();
  const wait =
    options.wait ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
  const deadline = Date.now() + 15_000;
  while (options.current() && Date.now() < deadline) {
    const latest = await options.read();
    if (!latest?.run || latest.run.runId !== options.runId) return false;
    if (latest.run.status === "cancelled") {
      const message = retractableCancelledInput(latest, options.runId);
      if (!message || !options.current()) return false;
      const undo = options.stage();
      if (!undo) return false;
      if (!(await options.consume(message.id))) {
        undo();
        return false;
      }
      return true;
    }
    if (["failed", "completed", "interrupted"].includes(latest.run.status))
      return false;
    await wait();
  }
  return false;
}
