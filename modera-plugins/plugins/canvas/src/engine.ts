import { randomUUID } from "node:crypto";
import type { DelegateDefinition, PluginSchedulingApi, ScheduledRunTarget } from "@modera/plugin-sdk";
import { activeRun, compileGraph } from "./graph";
import { CanvasStore, documentById } from "./store";
import type { CanvasExecution } from "./types";

export class CanvasEngine {
  private polling = false;
  constructor(private readonly store: CanvasStore, private readonly api: PluginSchedulingApi,
    private readonly roles: (project: string) => Promise<(DelegateDefinition & { enabled: boolean })[]>,
    private readonly scope: (project: string) => AbortSignal, private readonly changed: () => void) {}

  async start(projectId: string, canvasId: string, nodeId: string, revision: number, expectedHash: string) {
    const signal = this.scope(projectId); signal.throwIfAborted();
    const document = documentById(await this.store.read(), projectId, canvasId, revision);
    if (activeRun(document)) throw new Error("Stop or finish this canvas execution first");
    const node = document.nodes.find(item => item.id === nodeId);
    if (!node || node.excluded) throw new Error("Question node unavailable");
    const preview = compileGraph(document, nodeId);
    if (expectedHash !== preview.hash) throw new Error("Context changed; inspect the updated preview before running");
    if (preview.warnings.length) throw new Error(preview.warnings.join("\n"));
    const roleId = node.roleId || document.roleId;
    const role = (await this.roles(projectId)).find(item => item.id === roleId && item.enabled);
    if (!role) throw new Error("Select an enabled role");
    const selection = role.selection ?? node.selection ?? document.selection;
    if (!selection) throw new Error("Select an execution model on the canvas or role");
    if (!this.api.prepare || !this.api.target || !this.api.startRole || !this.api.snapshot) throw new Error("Update the host to enable canvas execution");
    const run: CanvasExecution = { id: randomUUID(), nodeId, graphHash: preview.hash, input: preview.context, prompt: preview.prompt, roleId: role.id, roleName: role.name,
      state: "starting", text: "", tools: [], startedAt: Date.now() };
    await this.store.update(state => {
      const current = documentById(state, projectId, canvasId, revision);
      if (activeRun(current)) throw new Error("Canvas already executing");
      current.runs.push(run); current.revision++; current.updatedAt = Date.now();
    });
    this.changed();
    let target: ScheduledRunTarget | undefined, startedId: string | undefined;
    try {
      signal.throwIfAborted();
      target = await this.api.target(projectId, "", selection);
      target = await this.api.prepare(target, node.title, true, { taskId: `${canvasId}:${run.id}`, workbenchId: "modera.canvas.workbench", conversationMode: "native" });
      const prepared = target;
      await this.store.update(state => { documentById(state, projectId, canvasId).runs.find(item => item.id === run.id)!.target = prepared; });
      signal.throwIfAborted();
      const started = await this.api.startRole(target, role, preview.prompt, signal, { workflowTools: ["ask_user_question"], context: preview.context });
      startedId = started.runId;
      await this.store.update(state => {
        const current = documentById(state, projectId, canvasId), execution = current.runs.find(item => item.id === run.id)!;
        execution.runId = started.runId; execution.state = "running"; current.revision++;
      });
      this.changed();
    } catch (error) {
      if (target && startedId) await this.api.stop?.(target, startedId).catch(() => {});
      await this.store.update(state => { const current = documentById(state, projectId, canvasId), execution = current.runs.find(item => item.id === run.id)!;
        execution.state = signal.aborted ? "cancelled" : "failed"; execution.error = String(error).slice(0, 4000); execution.finishedAt = Date.now(); current.revision++;
      });
      this.changed(); throw error;
    }
  }

  async reconcile() {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const document of (await this.store.read()).documents) {
        const run = activeRun(document);
        if (!run) continue;
        let next: Partial<CanvasExecution>;
        try {
          const signal = this.scope(document.projectId); signal.throwIfAborted();
          let runId = run.runId;
          if (!runId && run.target) runId = (await this.api.inspect(run.target)).runId;
          if (!run.target || !runId) {
            // A start may still be awaiting prepare; only reconcile unresolved allocation on restart.
            continue;
          }
          const snapshot = await this.api.snapshot!(run.target, runId);
          next = { runId, state: snapshot.outcome === "unknown" ? "interrupted" : snapshot.outcome,
            text: snapshot.text, tools: [...snapshot.tools], waitingForInput: !!snapshot.waitingForInput, truncated: !!snapshot.truncated,
            ...(snapshot.context ? { context: snapshot.context } : {}), ...(snapshot.eventSequence !== undefined ? { sequence: snapshot.eventSequence } : {}) };
          next.error = snapshot.outcome === "unknown" ? "Execution identity is unavailable; inspect its conversation" : undefined;
        } catch (error) {
          const unavailable = ["NOT_FOUND", "INVALID_STATE", "PERMISSION_DENIED"].includes((error as { code?: string })?.code ?? "");
          next = this.scope(document.projectId).aborted || unavailable
            ? { state: "interrupted", waitingForInput: false, error: "Execution scope or conversation is unavailable; inspect it before retrying" }
            : { error: `Execution observation failed: ${String(error).slice(0, 2000)}` };
        }
        if (JSON.stringify(next) === JSON.stringify(Object.fromEntries(Object.keys(next).map(key => [key, run[key as keyof CanvasExecution]])))) continue;
        await this.store.update(state => {
          const current = documentById(state, document.projectId, document.id), execution = current.runs.find(item => item.id === run.id)!;
          if (!["starting", "running"].includes(execution.state)) return;
          Object.assign(execution, next);
          if (next.state && next.state !== "running" && next.state !== "starting") {
            execution.finishedAt = Date.now(); execution.waitingForInput = false;
            const node = current.nodes.find(item => item.id === execution.nodeId);
            if (node && next.state === "completed") { node.answer = execution.text; node.answerTruncated = !!execution.truncated; node.generatedHash = execution.graphHash; }
            current.revision++;
          }
        });
        this.changed();
      }
    } finally { this.polling = false; }
  }

  async recover() {
    await this.store.update(state => {
      for (const document of state.documents) for (const run of document.runs) if (run.state === "starting" && !run.target) {
        run.state = "interrupted"; run.error = "Host restarted before conversation allocation; retry explicitly"; run.finishedAt = Date.now(); document.revision++;
      }
    });
    for (const document of (await this.store.read()).documents) {
      const run = activeRun(document);
      if (run?.state !== "starting" || !run.target || run.runId) continue;
      let inspected;
      try { inspected = await this.api.inspect(run.target); }
      catch { continue; }
      if (!inspected.busy && !inspected.runId) await this.store.update(state => {
        const current = documentById(state, document.projectId, document.id), pending = current.runs.find(item => item.id === run.id)!;
        pending.state = "interrupted"; pending.error = "Host restarted before the run started; retry explicitly"; pending.finishedAt = Date.now(); current.revision++;
      });
    }
    await this.reconcile();
  }

  async stop(projectId: string, canvasId: string) {
    const document = documentById(await this.store.read(), projectId, canvasId), run = activeRun(document);
    if (!run?.target || !run.runId || !this.api.stop) throw new Error("Run is still allocating; wait for its conversation");
    await this.api.stop(run.target, run.runId); await this.reconcile();
  }
}
