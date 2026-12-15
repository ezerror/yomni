import { OpenCodeChildren } from "../src/protocols/opencode-children.ts";

// Only translate the timeline API and edge shape. Run IDs, message
// assembly and lifecycle decisions come from the production tracker.
export const OPENCODE_ACP_DIALECT = OpenCodeChildren;
export class AcpTimelineTranslator {
  #edges = [];
  subagents = { drainEvidence: () => this.#edges.splice(0) };

  constructor({sessionId, dialect}) {
    this.sessionId = sessionId;
    this.Tracker = dialect;
  }

  openPrompt() {
    this.children = new this.Tracker(this.sessionId);
  }

  notification(method, params) {
    const change = this.children.observe(method, params);
    if (!change) return;
    const {runId, ...edge} = change;
    const handle = {runId};
    this.#edges.push(edge.type === "live" ? {...edge,child:{handle}} : {...edge,handle});
  }
}
