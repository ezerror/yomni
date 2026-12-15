import type { AgentEvent } from "@yomni/contracts";

type Fields = Record<string, any>;
type Tool = Extract<AgentEvent, { type:"external-tool" }>;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

const tools = new Map([
  ["spawnAgent","spawn_agent"], ["sendInput","send_input"], ["resumeAgent","resume_agent"],
  ["wait","wait_agent"], ["closeAgent","close_agent"], ["sendMessage","send_message"],
  ["followupTask","followup_task"], ["interruptAgent","interrupt_agent"], ["listAgents","list_agents"],
]);
const states = new Map([
  ["pendingInit","Pending init"], ["running","Running"], ["interrupted","Interrupted"],
  ["completed","Completed"], ["shutdown","Shutdown"], ["notFound","Not found"], ["failed","Failed"],
]);

const wireNames = new Map([...tools].map(([wire,name])=>[name,wire]));
export function rolloutCollaboration(item: Fields): Fields {
  const status = item.status === "in_progress" ? "inProgress" : item.status;
  return {
    ...item, type:"collabAgentToolCall", status,
    tool:wireNames.get(item.tool) ?? item.tool,
    receiverThreadIds:item.receiverThreadIds ?? item.receiver_thread_ids,
    reasoningEffort:item.reasoningEffort ?? item.reasoning_effort,
    agentsStates:item.agentsStates ?? item.agents_states,
  };
}

export function codexHelperLabel(item: Fields): string | undefined {
  if (item.type === "subAgentActivity" && text(item.agentPath)) {
    const parts = item.agentPath.split("/").filter(Boolean).map(part => part.trim());
    return (parts[0] === "root" ? parts.slice(1) : parts).filter(Boolean).join("/") || undefined;
  }
  if (item.type !== "collabAgentToolCall" || item.tool !== "spawnAgent" || !text(item.prompt)) return;
  const label = item.prompt.trim().replace(/\s+/g, " ");
  if (label.length <= 80) return label || undefined;
  return label.slice(0, 79).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function receivers(item: Fields) {
  return Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter(text) : [];
}

export function combineCollabCall(started: Fields, end: Fields): Fields {
  return {
    ...end,
    tool:end.tool ?? started.tool,
    receiverThreadIds:[...new Set([...receivers(started), ...receivers(end)])],
    prompt:end.prompt ?? started.prompt,
    model:end.model ?? started.model,
    reasoningEffort:end.reasoningEffort ?? started.reasoningEffort,
  };
}

function report(state: Fields | undefined, wait: boolean) {
  const status = state?.status;
  if (!text(status)) return;
  const message = text(state?.message) ? state.message : undefined;
  if (status === "errored") return "Error - " + (message ?? "Agent errored");
  if (status === "completed" && message) return wait ? message : "Completed - " + message;
  return states.get(status) ?? status;
}

function output(item: Fields, ids: string[], labels: string[]) {
  const wait = item.tool === "wait";
  const snapshots = item.agentsStates ?? {};
  const lines = ids.flatMap((id,index) => {
    if (!Object.hasOwn(snapshots,id)) return [];
    const value = report(snapshots[id],wait);
    return value ? [ids.length === 1 ? value : labels[index] + ": " + value] : [];
  });
  if (item.status !== "completed" && text(item.error?.message)) return item.error.message;
  if (item.tool === "spawnAgent") return ids.length && item.status === "completed" ? "Spawned" : "Agent spawn failed";
  if (item.tool === "closeAgent" && item.status === "completed") return "Closed";
  if (item.tool === "sendInput" && item.status === "completed") return "Sent input";
  if (item.tool === "resumeAgent") return report(snapshots[ids[0]!],false) ?? "Error - Agent resume failed";
  return lines.join("\n") || (wait ? "Finished waiting" : states.get(item.status) ?? item.status);
}

/** Keep start-only fields through a sparse completion. Names are local to
 * this transcript. Never use a native thread identifier as a display name. */
export class CodexCollaboration {
  private readonly starts = new Map<string,Fields>();
  private readonly labels = new Map<string,string>();
  constructor(private readonly lookup?: (id:string)=>string | undefined) {}

  accept(method: string, raw: Fields): Tool | undefined {
    const start = method === "item/started";
    const prior = this.starts.get(raw.id);
    const item = prior ? combineCollabCall(prior,raw) : raw;
    if (!text(item.tool) || !text(item.id)) return;
    if (start) this.starts.set(item.id,item);
    else this.starts.delete(item.id);
    const ids = [...new Set<string>(receivers(item))];
    const label = codexHelperLabel(item);
    if (label) for (const id of ids) if (!this.labels.has(id)) this.labels.set(id,label);
    const names = ids.map((id,index) => this.lookup?.(id) ?? this.labels.get(id) ?? "#" + (index+1));
    const description = item.tool === "spawnAgent" ? names[0] ?? label : names.join(", ");
    const running = start || item.status === "inProgress";
    const status = item.status ?? "completed";
    return {
      type:"external-tool", id:item.id, name:tools.get(item.tool) ?? item.tool, executionOrigin:"codex-native",
      status:running ? "running" : status === "completed" ? "completed" : "failed",
      input:{
        ...(description && {description}),
        ...(text(item.prompt) && {prompt:item.prompt}),
        ...(text(item.model) && {model:item.model}),
        ...(text(item.reasoningEffort) && {reasoningEffort:item.reasoningEffort}),
      },
      output:running ? "" : output({...item,status},ids,names),
    };
  }
}
