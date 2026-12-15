import { DroidTasks } from "../src/protocols/droid-activity.ts";

// Translate the evidence vocabulary only. The plugin owns every transition.
export const DROID_ACP_DIALECT = DroidTasks;

export class AcpTimelineTranslator {
  #events = [];
  subagents = { drainEvidence: () => this.#events.splice(0) };

  constructor({sessionId, dialect}) {
    this.sessionId = sessionId;
    this.Tasks = dialect;
  }

  openPrompt(id) {
    this.id = id;
    this.tasks = new this.Tasks(this.sessionId);
  }

  notification(method, params) {
    if (method !== "session/update") return;
    const change = this.tasks.update(params);
    if (!change || change.state === "pending") return;
    if (change.state === "working")
      this.#events.push({type:"live",child:{description:change.description}});
    else
      this.#events.push({type:"ended",outcome:change.state,
        ...(change.state === "succeeded" && {lastMessage:change.text})});
  }

  promptResult(id, result) {
    if (id === this.id) this.tasks.finish(result.stopReason);
  }
}
