import { join } from "node:path";
import { z } from "zod";
import type { HistoryConversationPage, PluginModule, ToolContext } from "@modera/plugin-sdk";
import { CanvasStore } from "./store";
import type { NativeTranscript } from "./native-turns";

export const activate: PluginModule["activate"] = async host => {
  if (!host.history) throw new Error("Native history capability required");
  const store = new CanvasStore(join(host.storagePath, "canvas.json"));
  await store.initialize();
  const positionsSchema = z.array(z.object({ id: z.string().min(1).max(400), x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict()).max(1000);

  async function readTranscript(sessionId: string, context: ToolContext): Promise<NativeTranscript> {
    const messages = new Map<string, NativeTranscript["messages"][number]>();
    let cursor: string | undefined, revision = "", bytes = 0, pages = 0;
    let branch: NativeTranscript["branchedFrom"];
    do {
      context.signal.throwIfAborted();
      const page = await host.history!.execute({ action: "conversation", sessionId, ...(cursor ? { cursor } : {}) }, context) as HistoryConversationPage;
      if (revision && revision !== page.revision) throw new Error("History changed; refresh the canvas");
      revision = page.revision;
      branch = page.branchedFrom;
      for (const part of page.messages) {
        const previous = messages.get(part.id);
        if ((previous?.text.length ?? 0) !== part.offset) throw new Error("History segment missing");
        const text = (previous?.text ?? "") + part.text;
        messages.set(part.id, { id: part.id, role: part.role, text });
        bytes += part.text.length;
      }
      if (++pages > 100 || bytes > 1000000 || messages.size > 1000) throw new Error("Canvas history display exceeds budget");
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return { sessionId, messages: [...messages.values()], omittedMessages: 0, ...(branch ? { branchedFrom: branch } : {}) };
  }

  return { ui: [{
    id: "modera.canvas.workbench", slot: "workbench", frontend: "workbench",
    workbench: { title: "Thought canvas", icon: "box", order: -105, locales: { "zh-CN": { title: "思维画布" } } },
    conversationView: { title: "Canvas", placement: "workbench", locales: { "zh-CN": { title: "画布" } } },
    requiredPermissions: ["history.read", "storage.read", "storage.write"],
    actionLimits: { maxValueChars: 400000 }, actions: ["positions", "collapsed"],
    async render(request, context) {
      if (!context.projectId) throw new Error("Select a project");
      let map = (await store.read()).projectMaps?.find(item => item.projectId === context.projectId);
      if (!map || (request.sessionId && !map.sessionIds.includes(request.sessionId))) {
        await store.update(state => {
          const maps = state.projectMaps ??= [];
          let current = maps.find(item => item.projectId === context.projectId);
          if (!current) {
            if (maps.length >= 100) throw new Error("Maximum project maps reached");
            current = { projectId: context.projectId!, sessionIds: [], positions: [] }; maps.push(current);
          }
          if (request.sessionId && !current.sessionIds.includes(request.sessionId)) {
            if (current.sessionIds.length >= 100) throw new Error("Maximum canvas conversations reached");
            current.sessionIds.push(request.sessionId);
            for (const position of state.nativeLayouts?.find(layout => layout.projectId === context.projectId && layout.sessionId === request.sessionId)?.positions ?? [])
              current.positions.push({ ...position, id: `${request.sessionId}:${position.id}` });
          }
        });
        map = (await store.read()).projectMaps!.find(item => item.projectId === context.projectId)!;
      }
      const transcripts: NativeTranscript[] = [], warnings: string[] = [];
      let budget = 0;
      for (const sessionId of map.sessionIds) {
        try {
          const transcript = await readTranscript(sessionId, context);
          budget += transcript.messages.reduce((sum, message) => sum + message.text.length, 0);
          if (budget > 2000000) throw new Error("Project canvas display exceeds budget");
          transcripts.push(transcript);
        } catch (cause) { warnings.push(`${sessionId}: ${String(cause)}`); }
      }
      return { title: "Thought canvas", conversationView: { hasContent: transcripts.some(transcript => transcript.messages.some(message => message.role === "user")) }, data: { nativeConversation: true, projectId: context.projectId, positions: map.positions, collapsedNodeIds: map.collapsedNodeIds ?? [], transcripts, warnings }, children: [] };
    },
    async act(action, context) {
      if (!context.projectId || !["positions", "collapsed"].includes(action.id)) throw new Error("Project canvas required");
      if (action.id === "collapsed") {
        const ids = z.array(z.string().min(1).max(400)).max(1000).parse(JSON.parse(action.value ?? "[]"));
        await store.update(state => {
          const map = state.projectMaps?.find(item => item.projectId === context.projectId);
          if (!map) throw new Error("Project canvas unavailable");
          map.collapsedNodeIds = [...new Set(ids)];
        });
        host.invalidateUi?.();
        return;
      }
      const positions = positionsSchema.parse(JSON.parse(action.value ?? "[]"));
      if (new Set(positions.map(position => position.id)).size !== positions.length) throw new Error("Duplicate node identity");
      await store.update(state => {
        const map = state.projectMaps?.find(item => item.projectId === context.projectId);
        if (!map) throw new Error("Project canvas unavailable");
        map.positions = positions;
      });
      host.invalidateUi?.();
    },
  }] };
};
