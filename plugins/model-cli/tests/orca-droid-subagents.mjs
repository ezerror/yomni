import assert from "node:assert/strict";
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

// Run identical out-of-order frames through both time lines. The original
// tests check labels and the final reply separately from these transitions.
export async function compareDroidTasks(upstream) {
  const { AcpTimelineTranslator: Original } = await upstream.import("/src/main/acp/timeline/acp-timeline-translator.ts");
  const { DROID_ACP_DIALECT: dialect } = await upstream.import("/src/main/acp/acp-dialects/droid-dialect.ts");
  function trace(lane, frames) {
    try {
      lane.openPrompt("turn", 1);
      for (const [i, frame] of frames.entries()) {
        lane.notification("session/update", { sessionId:"droid",
          update:{sessionUpdate:"tool_call_update", name:"Task", toolCallId:"child", ...frame} }, i + 2);
      }
      return lane.subagents.drainEvidence().map(edge => edge.type === "ended" ? edge.outcome : edge.type);
    } finally {
      lane.dispose?.();
    }
  }
  const results = { matched: 0, titleOnlyDifferences: 0 };
  for (const start of [{status:"in_progress"}, {content:[]}, {_meta:{subagent_session_info:{}}},
    {status:"pending", _meta:{subagent_session_info:{session_id:"worker"}}}]) {
    for (const end of [
      {status:"completed",rawOutput:{text:"done"}},
      {status:"completed",name:undefined,title:"Index files",rawOutput:{text:"done"}},
      {status:"failed",rawOutput:{text:"Bad input"}},
      {status:"failed",rawOutput:{text:"Tool execution was interrupted"}},
    ]) {
      for (const late of [{status:"in_progress"},{_meta:{subagent_session_info:{}}},{status:"pending"}]) {
        const frames = [{sessionUpdate:"tool_call",status:"pending",rawInput:{description:"Look up"}}, start,
          {status:"completed",content:[]}, end, late];
        const expected = trace(new Original({sessionId:"droid",dialect}), frames);
        const actual = trace(new AcpTimelineTranslator({sessionId:"droid",dialect:DroidTasks}), frames);
        if (end.title) {
          // Droid 1.17.2 always includes name. For a synthetic title-only receipt
          // after a result-less close, Yomni still owns the pending call by ID.
          assert.deepEqual(actual, ["live","succeeded"], JSON.stringify(frames));
          if (!expected.includes("succeeded")) {
            assert.deepEqual(expected, late.status === "pending" ? ["live"] : ["live","live"], JSON.stringify(frames));
            results.titleOnlyDifferences++;
            continue;
          }
        }
        assert.equal(expected.length, 2, JSON.stringify({frames,expected}));
        assert.deepEqual(actual, expected, JSON.stringify(frames));
        results.matched++;
      }
    }
  }
  return results;
}
