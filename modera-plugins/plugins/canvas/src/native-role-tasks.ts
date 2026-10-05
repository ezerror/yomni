import { randomUUID } from "node:crypto";
import type { DelegateDefinition, ScheduledRunTarget, PluginSchedulingApi, ToolContext } from "@modera/plugin-sdk";
import type { NativeTranscript } from "./native-turns";
import type { CanvasState, NativeRoleStartup } from "./types";
import { CanvasStore } from "./store";

export interface NativeRole extends DelegateDefinition { enabled: boolean; description: string }

/** Startup identity only: execution, messages and role policy stay with the host. */
export class NativeRoleTasks {
  constructor(private readonly store: CanvasStore, private readonly runtime: PluginSchedulingApi, private readonly roles: (context: ToolContext) => Promise<readonly NativeRole[]>, private readonly transcript: (sessionId: string, context: ToolContext) => Promise<NativeTranscript>, private readonly changed: () => void) {}
  async catalog(context: ToolContext) {
    return (await this.roles(context)).filter(role => role.enabled).map(({ id, name, description }) => ({ id, name, description }));
  }
  async recover(canvasId: string, context: ToolContext): Promise<void> {
    context.signal.throwIfAborted();
    const state = await this.store.read();
    const canvas = state.nativeCanvases?.find(item => item.id === canvasId && item.projectId === context.projectId && !item.archived);
    const startup = state.roleStartups?.find(item => item.canvasId === canvasId && item.projectId === context.projectId)?.startup;
    if (!canvas || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvasId || !startup || startup.state !== "attention" || !startup.target || !startup.runId || !canvas.sessionIds.includes(startup.target.sessionId)) throw new Error("Exact native role receipt unavailable; review the conversation without resending");
    const check = async () => {
      context.signal.throwIfAborted();
      const status = await this.runtime.inspect(startup.target!, startup.runId);
      if (status.runId !== startup.runId || status.outcome === "unknown") throw new Error("Exact native role run unavailable");
    };
    await check();
    const transcript = await this.transcript(startup.target.sessionId, context);
    const messageId = transcript.run?.startMessageId;
    if (!messageId || !transcript.messages.some(message => message.id === messageId && message.role === "user")) throw new Error("Exact native role question unavailable");
    await check();
    await this.store.update(current => {
      context.signal.throwIfAborted();
      const fixed = current.nativeCanvases?.find(item => item.id === canvasId && item.projectId === context.projectId && !item.archived);
      const journal = current.roleStartups?.find(item => item.canvasId === canvasId && item.projectId === context.projectId)?.startup;
      if (!fixed?.sessionIds.includes(startup.target!.sessionId) || current.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvasId || !journal || JSON.stringify(journal) !== JSON.stringify(startup)) throw new Error("Role startup changed");
      journal.state = "started"; journal.messageId = messageId; delete journal.error;
    });
    this.changed();
  }
  async start(input: { workspaceKey: string; roleId: string; content: string; selection: ScheduledRunTarget["selection"]; attachmentIds?: readonly string[]; contextMode?: "compiled"; contextInput?: string }, context: ToolContext) {
    context.signal.throwIfAborted();
    if (!context.projectId || !input.content.trim() || input.content.length > 100000 || !this.runtime.target || !this.runtime.prepare || !this.runtime.startRole) throw new Error("Native role execution unavailable");
    if ((input.contextMode === "compiled") !== (input.contextInput !== undefined) || (input.contextInput !== undefined && (!input.contextInput.trim() || input.contextInput.length > 100000))) throw new Error("Compiled original input required");
    const projectId = context.projectId, state = await this.store.read();
    const canvas = state.nativeCanvases?.find(item => item.id === input.workspaceKey && item.projectId === projectId && !item.archived);
    if (!canvas || state.activeCanvases?.find(item => item.projectId === projectId)?.canvasId !== canvas.id) throw new Error("Role task canvas changed");
    if (canvas.sessionIds.length >= 100) throw new Error("Maximum canvas conversations reached");
    const previous = state.roleStartups?.find(item => item.canvasId === canvas.id && item.projectId === projectId)?.startup;
    if (previous) {
      if (previous.state !== "started" || !previous.target || !previous.runId) throw new Error("Review the previous role startup before retrying");
      const status = await this.runtime.inspect(previous.target, previous.runId);
      if (status.busy || !["completed", "cancelled", "failed", "interrupted"].includes(status.outcome)) throw new Error("Wait for the previous role task to finish");
    }
    for (const id of canvas.sessionIds) {
      const source = await this.transcript(id, context);
      if (source.run && ["starting", "running", "pause-requested", "paused"].includes(source.run.status)) throw new Error("Wait for the current conversation to finish");
    }
    const role = (await this.roles(context)).find(item => item.id === input.roleId && item.enabled);
    if (!role) throw new Error("Selected role unavailable");
    const identity = randomUUID();
    await this.store.update(current => {
      context.signal.throwIfAborted();
      const fixed = current.nativeCanvases?.find(item => item.id === canvas.id && item.projectId === projectId && !item.archived);
      const prior = current.roleStartups?.find(item => item.canvasId === canvas.id && item.projectId === projectId)?.startup;
      if (!fixed || current.activeCanvases?.find(item => item.projectId === projectId)?.canvasId !== canvas.id || JSON.stringify(fixed.sessionIds) !== JSON.stringify(canvas.sessionIds) || JSON.stringify(prior) !== JSON.stringify(previous)) throw new Error("Role task canvas changed");
      current.roleStartups = [...(current.roleStartups ?? []).filter(item => item.canvasId !== canvas.id || item.projectId !== projectId), { canvasId: canvas.id, projectId, startup: { id: identity, roleId: role.id, roleName: role.name, state: "preparing", createdAt: Date.now() } }];
    });
    this.changed();
    const update = (change: (startup: NativeRoleStartup, current: CanvasState) => void) => this.store.update(current => {
      const journal = current.roleStartups?.find(item => item.canvasId === canvas.id && item.projectId === projectId)?.startup;
      if (!journal || journal.id !== identity) throw new Error("Role startup identity changed");
      change(journal, current);
    });
    try {
      const target = await this.runtime.target(projectId, "", role.selection ?? input.selection);
      context.signal.throwIfAborted();
      const prepared = await this.runtime.prepare(target, (input.contextInput ?? input.content).trim().split(/\r?\n/, 1)[0]!.slice(0, 200), true, { taskId: identity, workbenchId: "modera.canvas.workbench", conversationMode: "native" });
      await update(journal => { journal.target = prepared; journal.state = "prepared"; });
      await update((journal, current) => {
        const fixed = current.nativeCanvases?.find(item => item.id === canvas.id && item.projectId === projectId);
        if (!fixed || fixed.archived || fixed.sessionIds.length >= 100) throw new Error("Role task canvas unavailable");
        if (!fixed.sessionIds.includes(prepared.sessionId)) fixed.sessionIds.push(prepared.sessionId);
      });
      this.changed(); context.signal.throwIfAborted();
      const freshRole = (await this.roles(context)).find(item => item.id === input.roleId && item.enabled);
      if (!freshRole) throw new Error("Selected role unavailable");
      const beforeStart = await this.store.read();
      context.signal.throwIfAborted();
      if (beforeStart.activeCanvases?.find(item => item.projectId === projectId)?.canvasId !== canvas.id || !beforeStart.nativeCanvases?.some(item => item.id === canvas.id && item.projectId === projectId && !item.archived)) throw new Error("Role task canvas changed");
      // The scheduling host binds plugin lifetime; the UI deadline covers startup only.
      const execution = new AbortController();
      const abortStartup = () => execution.abort(context.signal.reason);
      context.signal.addEventListener("abort", abortStartup, { once: true });
      if (context.signal.aborted) abortStartup();
      let started: { runId: string };
      try {
        started = await this.runtime.startRole(prepared, structuredClone(freshRole), input.content, execution.signal, { workflowTools: ["ask_user_question"], ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}), ...(input.contextMode ? { contextMode: input.contextMode, contextInput: input.contextInput! } : {}) });
      } finally { context.signal.removeEventListener("abort", abortStartup); }
      await update(journal => { journal.runId = started.runId; journal.roleName = freshRole.name; });
      const transcript = await this.transcript(prepared.sessionId, context), messageId = transcript.run?.startMessageId;
      if (!messageId || !transcript.messages.some(message => message.id === messageId && message.role === "user")) throw new Error("Native role question receipt unavailable");
      await update(journal => { journal.messageId = messageId; journal.state = "started"; });
      this.changed(); return { sessionId: prepared.sessionId, runId: started.runId, messageId };
    } catch (cause) {
      await update(journal => { journal.state = "attention"; journal.error = String(cause).slice(0, 2000); });
      this.changed(); throw cause;
    }
  }
}
