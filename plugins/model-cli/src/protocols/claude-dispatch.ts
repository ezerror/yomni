import type { ClaudeChannel } from "./claude-channel";
import { claudeChildFrame } from "./claude-startup";

function uuidList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === "string" && id.trim().length > 0);
}

/** A stream-json process carries exactly one Yomni input. The result frame's
 * own uuid identifies the frame, not the user message that it answers. */
export class ClaudeDispatch {
  private atomic = false;
  private started = false;
  private lifecycle = false;
  private queued = false;
  private acceptedInput = false;
  private interruptNotice = false;
  private conflict = false;
  private resultSeen = false;
  private workObserved = false;
  private unstartedCancellation = false;

  readonly sessionId: string;
  readonly uuid: string;

  constructor(sessionId: string, uuid: string) {
    this.sessionId = sessionId;
    this.uuid = uuid;
  }

  matchesResult(message: Record<string, unknown>) {
    const primary = message.user_message_uuid;
    const members = message.user_message_uuids;
    // Older CLIs do not attach either field. A folded result can name a
    // different primary input, but its explicit list must include our UUID.
    if (primary === undefined && members === undefined) return true;
    if (message.session_id !== this.sessionId) return false;
    if (members !== undefined) return uuidList(members) && members.includes(this.uuid) &&
      (primary === undefined || (typeof primary === "string" && members.includes(primary)));
    return primary === this.uuid;
  }

  // Observe on receipt: the streaming reader may already have been aborted.
  observe(message: Record<string, unknown>) {
    // A replay of this input and the provider's error row are expected on a
    // first-request rejection. Any actual output/tool activity rules it out.
    const blocks = (message.message as { content?: unknown } | undefined)?.content;
    if (claudeChildFrame(message) || message.type === "control_request" || message.type === "stream_event" ||
        (message.type === "user" && message.uuid !== this.uuid) ||
        (message.type === "assistant" && ((!message.error && !message.api_error) ||
          (Array.isArray(blocks) && blocks.some(block => block?.type !== "text"))))) this.workObserved = true;
    if (claudeChildFrame(message)) return;
    if (message.type === "result") this.resultSeen = true;
    if (message.session_id !== this.sessionId) return;
    if (message.type === "system" && message.subtype === "init") {
      this.atomic = Array.isArray(message.capabilities) &&
        message.capabilities.includes("interrupt_cancel_queued_v1");
      this.lifecycle = Array.isArray(message.capabilities) && message.capabilities.includes("msg_lifecycle_v1");
    }
    if (message.type === "command_lifecycle") {
      if (message.command_uuid !== this.uuid) {
        if (message.state === "queued" || message.state === "started") this.conflict = true;
        return;
      }
      // A command may be queued again after starting. Never downgrade it.
      if (message.state === "queued") this.queued = true;
      if (message.state === "started" || message.state === "completed") this.started = true;
      if (message.state === "cancelled" && !this.started) this.unstartedCancellation = true;
    }
    if (message.type === "user" && message.uuid !== this.uuid) {
      if (Array.isArray(blocks) && blocks.length === 1 &&
          blocks[0]?.type === "text" && blocks[0].text === "[Request interrupted by user]")
        this.interruptNotice = true;
      else this.acceptedInput = true;
    }
    if (message.type === "assistant" || message.type === "stream_event" ||
        message.type === "control_request" || (message.type === "user" && message.uuid === this.uuid)) {
      this.started = true;
      this.acceptedInput = true;
    }
  }

  confirmedRejection(message: Record<string, unknown>, input: string) {
    if (this.workObserved || this.conflict || input.trimStart().startsWith("/")) return false;
    return message.type === "result" && message.is_error === true && message.terminal_reason === "api_error" &&
      (message.api_error_status === 401 || message.api_error_status === 403 || message.api_error_status === 429) &&
      message.num_turns === 1 && message.session_id === this.sessionId && message.user_message_uuid === this.uuid &&
      uuidList(message.user_message_uuids) && message.user_message_uuids.length === 1 &&
      message.user_message_uuids[0] === this.uuid;
  }

  /** During UserPromptSubmit the CLI can report started, then abort before
   * echoing the input. Slash commands may execute without such an echo. */
  droppedBeforeExecution(message: Record<string, unknown>, text: string) {
    return this.lifecycle && this.started && this.interruptNotice && !this.acceptedInput &&
      !this.conflict && !text.trimStart().startsWith("/") &&
      message.terminal_reason === "aborted_streaming" && message.session_id === this.sessionId &&
      message.user_message_uuid === this.uuid && uuidList(message.user_message_uuids) &&
      message.user_message_uuids.length === 1 && message.user_message_uuids[0] === this.uuid;
  }

  get canRestore() {
    return !this.started && !this.acceptedInput && !this.resultSeen && !this.conflict;
  }

  get hasTurnEvidence() {
    return this.workObserved || this.acceptedInput || this.started || this.queued || this.conflict;
  }

  async interrupt(channel: Pick<ClaudeChannel, "request">): Promise<"withdrawn" | "accepted" | "unknown"> {
    if (this.conflict) return "unknown";
    const atomic = this.atomic;
    const receipt = await channel.request<{ still_queued?: unknown; cancelled?: unknown }>(
      "interrupt", atomic ? { cancel_queued: true } : {},
    );
    const { still_queued: queued, cancelled = [] } = receipt;
    if (!uuidList(queued) || !uuidList(cancelled) || this.conflict) return "unknown";
    if (cancelled.length) {
      if (!atomic || queued.length || cancelled.length !== 1 || cancelled[0] !== this.uuid)
        return "unknown";
      return this.canRestore ? "withdrawn" : "unknown";
    }
    if (queued.length) {
      // Older Claude versions need a separate, positively acknowledged
      // withdrawal. Never act on a different command or an ambiguous queue.
      if (atomic || queued.length !== 1 || queued[0] !== this.uuid || !this.canRestore) return "unknown";
      const result = await channel.request<{ cancelled?: unknown }>(
        "cancel_async_message", { message_uuid: this.uuid },
      );
      return result.cancelled === true && this.canRestore ? "withdrawn" : "unknown";
    }
    if (this.unstartedCancellation && this.canRestore) return "withdrawn";
    return "accepted";
  }
}
