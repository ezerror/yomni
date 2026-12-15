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

export const missingSession =
  /no conversation found with session id|session (?:not found|does not exist)|could not find (?:the )?(?:conversation|session)/i;

export class MissingClaudeSession extends Error {}

export class ClaudeStartup {
  error?: Error;
  sent = false;
  constructor(
    private readonly target: string,
    readonly resumesTranscript: boolean,
    private readonly entryId?: string,
  ) {}

  observe(frame: Record<string, unknown>) {
    if (frame.parent_tool_use_id || this.error) return;
    if (frame.session_id !== this.target && claudeForeignFrameRefusesStartup(frame, this)) {
      this.error = new Error("Claude could not confirm the requested session. Reopen the conversation before retrying.");
    }
    // A missing transcript entry can arrive on stdout instead of an
    // initialize response. Only allow history fallback before delivery.
    if (!this.sent && this.resumesTranscript && frame.type === "result" &&
        frame.subtype === "error_during_execution" && frame.is_error === true &&
        frame.num_turns === 0 && Array.isArray(frame.errors) &&
        frame.errors.some(reason => typeof reason === "string" &&
          (missingSession.test(reason) || (this.entryId && reason === `No message found with message.uuid of: ${this.entryId}`)))) {
      this.error = new MissingClaudeSession("Claude CLI history no longer exists");
    }
    if (this.error) throw this.error;
  }
}
