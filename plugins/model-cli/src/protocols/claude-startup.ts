// Older Claude releases send resume hooks under a temporary boot id. Only
// that specific hook can differ from the expected root session on resume.
export function claudeForeignFrameRefusesStartup(
  frame: Record<string, unknown>,
  launch: { resumesTranscript: boolean },
) {
  if (frame.type !== "system") return false;
  if (frame.subtype === "init") return true;
  if (frame.subtype !== "hook_started" && frame.subtype !== "hook_response") return false;
  const hook = frame.hook_name;
  return typeof frame.session_id === "string" && frame.session_id.length > 0 &&
    typeof hook === "string" && hook.startsWith("SessionStart:") &&
    !(launch.resumesTranscript && hook === "SessionStart:resume");
}

export function claudeChildFrame(frame: Record<string, unknown>) {
  return typeof frame.parent_tool_use_id === "string";
}

export class MissingClaudeSession extends Error {}

export class ClaudeStartup {
  error?: Error;
  sent = false;
  constructor(
    private readonly target: string,
    readonly resumesTranscript: boolean,
    private readonly entryId?: string,
    private readonly sourceThread = target,
  ) {}

  missingReason(reason: unknown) {
    if (!this.resumesTranscript || typeof reason !== "string") return false;
    const text = reason.trim();
    return text === `No conversation found with session ID: ${this.sourceThread}` ||
      (!!this.entryId && text === `No message found with message.uuid of: ${this.entryId}`);
  }

  // A generic "session not found" can refer to a tool or a nested run.
  // Only a turnless refusal of the requested resume point permits import.
  missingResult(frame: Record<string, unknown>) {
    return !claudeChildFrame(frame) && frame.type === "result" &&
      frame.subtype === "error_during_execution" && frame.is_error === true &&
      frame.num_turns === 0 && !frame.resume_reason && !frame.user_message_uuid &&
      (frame.user_message_uuids == null ||
        (Array.isArray(frame.user_message_uuids) && !frame.user_message_uuids.length)) &&
      (frame.session_id == null || frame.session_id === this.target || frame.session_id === this.sourceThread) &&
      Array.isArray(frame.errors) && frame.errors.some(reason => this.missingReason(reason));
  }

  observe(frame: Record<string, unknown>) {
    if (claudeChildFrame(frame) || this.error) return;
    if (frame.session_id !== this.target && claudeForeignFrameRefusesStartup(frame, this)) {
      this.error = new Error("Claude could not confirm the requested session. Reopen the conversation before retrying.");
    }
    if (!this.sent && frame.type === "result") {
      this.error = this.missingResult(frame)
        ? new MissingClaudeSession("Claude CLI history no longer exists")
        : new Error("Claude ended before receiving the prompt. Check the CLI session before retrying.");
    }
    if (this.error) throw this.error;
  }
}
