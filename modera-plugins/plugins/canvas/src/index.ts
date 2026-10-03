import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { DelegateDefinition, HistoryConversationCatalog, HistoryConversationPage, PluginModule, ToolContext } from "@modera/plugin-sdk";
import { activeRun, graphSnapshot, nodeSchema, selectionSchema, staleNodes, validateGraph } from "./graph";
import { CanvasEngine } from "./engine";
import { CanvasStore, documentById } from "./store";
import type { CanvasData, CanvasDocument, CanvasNode } from "./types";
import { documentView, previewView } from "./view";

const titleSchema = z.string().trim().min(1).max(200).refine(value => !/[\r\n]/.test(value));
export const activate: PluginModule["activate"] = async host => {
  if (!host.scheduling || !host.history) throw new Error("Canvas host capabilities unavailable");
  const rolesService = host.services?.["modera.subagents.roles"];
  if (!rolesService) throw new Error("Role catalog unavailable");
  const store = new CanvasStore(join(host.storagePath, "canvas.json")); await store.initialize();
  const changed = () => host.invalidateUi?.();
  const scope = (project: string) => host.scopeSignal?.(project) ?? host.signal;
  const roles = async (projectId: string) => (await rolesService.call("catalog", {}, { projectId, signal: scope(projectId) }) as { roles: (DelegateDefinition & { enabled: boolean })[] }).roles;
  const engine = new CanvasEngine(store, host.scheduling, roles, scope, changed);
  let error = "";
  const histories = new Map<string, HistoryConversationCatalog>();
  const selections = new Map<string, { canvasId: string; nodeId?: string }>();
  const exports = new Map<string, NonNullable<CanvasData["exportPart"]>>();
  await engine.recover().catch(cause => { error = String(cause); });
  const timer = setInterval(() => {
    void engine.reconcile().then(() => { if (error) { error = ""; changed(); } }).catch(cause => { const next = String(cause); if (next !== error) { error = next; changed(); } });
  }, 750);
  timer.unref(); host.signal.addEventListener("abort", () => clearInterval(timer), { once: true });

  async function create(projectId: string, title: unknown, graph = { nodes: [], edges: [] } as ReturnType<typeof validateGraph>) {
    const document: CanvasDocument = { id: randomUUID(), projectId, title: titleSchema.parse(title), revision: 0, updatedAt: Date.now(), roleId: "explorer", ...graph, undo: [], redo: [], runs: [] };
    await store.update(state => { if (state.documents.length >= 100) throw new Error("Maximum 100 canvases"); state.documents.push(document); });
    selections.set(projectId, { canvasId: document.id });
    return document;
  }

  async function importHistory(context: ToolContext, canvasId: string, sessionId: string) {
    const projectId = context.projectId;
    if (!projectId) throw new Error("Project required");
    const before = documentById(await store.read(), projectId, canvasId);
    if (activeRun(before)) throw new Error("Finish the current execution before importing");
    const messages = new Map<string, HistoryConversationPage["messages"][number]>();
    let cursor: string | undefined, revision = "", pages = 0, budget = 0;
    do {
      context.signal.throwIfAborted();
      const page = await host.history!.execute({ action: "conversation", sessionId, ...(cursor ? { cursor } : {}) }, context) as HistoryConversationPage;
      if (revision && page.revision !== revision) throw new Error("History changed; restart import");
      revision = page.revision;
      for (const part of page.messages) {
        const previous = messages.get(part.id);
        if ((previous?.text.length ?? 0) !== part.offset) throw new Error("History parts are incomplete");
        const joined = previous ? { ...previous, text: previous.text + part.text, nextOffset: part.nextOffset } : part;
        messages.set(part.id, joined); budget += part.text.length;
      }
      if (++pages > 500 || budget > 2000000) throw new Error("History exceeds import budget; select individual excerpts instead");
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    if ([...messages.values()].some(message => message.nextOffset !== null)) throw new Error("Incomplete history export");
    const imported: CanvasNode[] = [];
    const baseX = before.nodes.length ? Math.max(...before.nodes.map(node => node.position.x)) + 370 : 0;
    let current: CanvasNode | undefined;
    for (const message of messages.values()) {
      const origin = { sessionId, messageIds: [message.id], revision,
        ...(message.attachments?.length ? { missingAttachments: message.attachments.map(file => file.name) } : {}) };
      if (message.text.length > 40000) throw new Error("A message exceeds the node limit; import a selected excerpt");
      if (message.role === "user") {
        current = { id: randomUUID(), kind: "question", title: message.text.split("\n")[0]!.trim().slice(0, 120) || "Imported question", body: message.text, answer: "",
          position: { x: baseX + imported.filter(node => node.kind === "question").length * 370, y: 0 }, roleId: "", excluded: false, collapsed: false, origin };
        imported.push(current);
      } else if (message.role === "assistant" && current && !message.tools?.length) {
        current.answer += (current.answer ? "\n\n" : "") + message.text; current.origin!.messageIds.push(message.id);
        if (message.attachments?.length) current.origin!.missingAttachments = [...(current.origin!.missingAttachments ?? []), ...message.attachments.map(file => file.name)];
      } else {
        imported.push({ id: randomUUID(), kind: "material", title: message.role === "tool" ? `Tool result: ${message.toolCallId ?? message.id}` : "Historical tool exchange",
          body: [message.text, ...(message.tools ?? []).map(tool => `Historical tool ${tool.name} (${tool.id}):\n${JSON.stringify(tool.input)}`)].join("\n\n"), answer: "",
          position: { x: current?.position.x ?? 0, y: 310 + imported.filter(node => node.kind === "material").length * 220 }, roleId: "", excluded: true, collapsed: true, origin });
      }
    }
    await store.update(state => {
      const document = documentById(state, projectId, canvasId, before.revision);
      if (document.nodes.some(node => node.origin?.sessionId === sessionId && node.origin.revision === revision)) throw new Error("This history revision is already imported");
      if (document.nodes.some(node => node.origin?.sessionId === sessionId)) throw new Error("Import an updated session into a new canvas to preserve your edits");
      document.undo.push(graphSnapshot(document)); document.undo = document.undo.slice(-20); document.redo = [];
      const chain = imported.filter(node => node.kind === "question");
      document.nodes.push(...imported);
      for (let i = 1; i < chain.length; i++) document.edges.push({ id: randomUUID(), source: chain[i - 1]!.id, target: chain[i]!.id, kind: "structure", depth: "node", order: 0, excluded: false });
      validateGraph(graphSnapshot(document)); document.revision++; document.updatedAt = Date.now();
    });
  }

  return {
    sessionDeleted: async event => {
      histories.delete(event.projectId);
      await store.update(state => { for (const document of state.documents.filter(item => item.projectId === event.projectId)) {
        let dirty = false;
        for (const run of document.runs.filter(item => item.target?.sessionId === event.sessionId && ["starting", "running"].includes(item.state))) {
          run.state = "interrupted"; run.error = "Execution conversation was deleted"; run.waitingForInput = false; run.finishedAt = Date.now(); dirty = true;
        }
        // User-authored/imported copies remain, but cannot masquerade as a live source.
        for (const node of document.nodes.filter(item => item.origin?.sessionId === event.sessionId && !item.excluded)) { node.excluded = true; dirty = true; }
        if (dirty) { document.revision++; document.updatedAt = Date.now(); }
      } }); changed();
    },
    ui: [{
      id: "modera.canvas.conversation", slot: "workbench", frontend: "workbench",
      actionLimits: { maxValueChars: 400000 },
      workbench: { title: "Conversation map", icon: "box", order: -106, locales: { "zh-CN": { title: "会话画布" } } },
      conversationView: { title: "Canvas", locales: { "zh-CN": { title: "画布" } } },
      requiredPermissions: ["history.read", "storage.read", "storage.write"], actions: ["positions"],
      async render(request, context) {
        if (!context.projectId) throw new Error("Select a project");
        const layout = (await store.read()).nativeLayouts?.find(item => item.projectId === context.projectId && item.sessionId === request.sessionId);
        return { title: "Conversation map", data: { nativeConversation: true, positions: layout?.positions ?? [] }, children: [] };
      },
      async act(action, context, request) {
        if (action.id !== "positions" || !context.projectId || !request.sessionId || context.sessionId !== request.sessionId) throw new Error("Native conversation binding required");
        const positions = z.array(z.object({ id: z.string().min(1).max(200), x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict()).max(1000).parse(JSON.parse(action.value ?? "[]"));
        if (new Set(positions.map(item => item.id)).size !== positions.length) throw new Error("Duplicate layout identity");
        await store.update(state => {
          const layouts = state.nativeLayouts ??= [];
          const current = layouts.find(item => item.projectId === context.projectId && item.sessionId === request.sessionId);
          if (current) current.positions = positions;
          else { if (layouts.length >= 1000) throw new Error("Maximum native layouts reached"); layouts.push({ projectId: context.projectId!, sessionId: request.sessionId, positions }); }
        });
        changed();
      },
    }, {
      id: "modera.canvas.workbench", slot: "workbench", frontend: "workbench",
      actionLimits: { maxValueChars: 2000000, timeoutMs: 60000 },
      viewLimits: { maxChars: 10000000, maxValues: 120000 },
      workbench: { title: "Thought canvas", icon: "box", order: -105, locales: { "zh-CN": { title: "思维画布" } } },
      requiredPermissions: ["storage.read", "storage.write"],
      actions: ["select", "focus", "export", "create", "rename", "delete", "node", "display", "fork", "removeNode", "positions", "edge", "removeEdge", "settings", "undo", "redo", "generate", "stop", "refresh", "history", "importHistory", "import"],
      async act(action, context, request) {
        if (!context.projectId || request.sessionId) throw new Error("Open the canvas from the project workbench");
        const projectId = context.projectId;
        const signal = scope(projectId); signal.throwIfAborted();
        context = { ...context, signal: AbortSignal.any([context.signal, signal]) };
        if ((action.value?.length ?? 0) > 2000000) throw new Error("Canvas action exceeds budget");
        const input = JSON.parse(action.value ?? "{}") as Record<string, unknown>;
        if (["select", "focus", "export"].includes(action.id)) {
          const document = documentById(await store.read(), projectId, input.canvasId);
          if (action.id === "export") {
            if (document.revision !== z.number().int().parse(input.revision)) throw new Error("Canvas changed during export; retry");
            const offset = z.number().int().min(0).parse(input.offset);
            const text = JSON.stringify({ version: 1, title: document.title, graph: graphSnapshot(document) });
            if (offset > text.length) throw new Error("Invalid export offset");
            const part = text.slice(offset, offset + 100000), next = offset + part.length;
            exports.set(projectId, { canvasId: document.id, revision: document.revision, offset, text: part, nextOffset: next < text.length ? next : null });
          } else {
            const nodeId = action.id === "focus" ? z.string().parse(input.nodeId) : undefined;
            if (nodeId && !document.nodes.some(node => node.id === nodeId)) throw new Error("Node unavailable");
            selections.set(projectId, { canvasId: document.id, ...(nodeId ? { nodeId } : {}) }); exports.delete(projectId);
          }
        }
        else if (action.id === "create") await create(projectId, input.title);
        else if (action.id === "refresh") await engine.reconcile();
        else if (action.id === "history") histories.set(projectId, await host.history!.execute({ action: "conversations", ...(typeof input.cursor === "string" ? { cursor: input.cursor } : {}) }, context) as HistoryConversationCatalog);
        else if (action.id === "import") {
          const bundle = z.object({ version: z.literal(1), title: titleSchema, graph: z.unknown() }).strict().parse(input.bundle);
          const graph = validateGraph(bundle.graph);
          // Execution/audit identity is never restored from an untrusted portable file.
          graph.nodes.forEach(node => { delete node.generatedHash; });
          await create(projectId, bundle.title, graph);
        } else if (action.id === "importHistory") await importHistory(context, z.string().parse(input.canvasId), z.string().uuid().parse(input.sessionId));
        else if (action.id === "generate") await engine.start(projectId, z.string().parse(input.canvasId), z.string().parse(input.nodeId), z.number().int().parse(input.revision), z.string().parse(input.hash));
        else if (action.id === "stop") await engine.stop(projectId, z.string().parse(input.canvasId));
        else await store.update(state => {
          const document = documentById(state, projectId, input.canvasId, z.number().int().parse(input.revision));
          if (action.id === "rename") document.title = titleSchema.parse(input.title);
          else if (action.id === "display") {
            const node = document.nodes.find(item => item.id === input.nodeId);
            if (!node) throw new Error("Node unavailable");
            node.collapsed = z.boolean().parse(input.collapsed);
          }
          else if (action.id === "positions") {
            const positions = z.array(z.object({ id: z.string(), position: nodeSchema.shape.position }).strict()).max(1000).parse(input.positions);
            for (const item of positions) { const node = document.nodes.find(node => node.id === item.id); if (!node) throw new Error("Node unavailable"); node.position = item.position; }
          } else {
            if (activeRun(document)) throw new Error("Finish or stop the current run before editing context");
            if (action.id === "delete") { state.documents = state.documents.filter(item => item.id !== document.id); return; }
            if (action.id === "settings") {
              document.roleId = z.string().max(200).parse(input.roleId); document.selection = input.selection ? selectionSchema.parse(input.selection) : undefined;
            } else if (action.id === "undo" || action.id === "redo") {
              const from = action.id === "undo" ? document.undo : document.redo, to = action.id === "undo" ? document.redo : document.undo;
              const graph = from.pop(); if (!graph) throw new Error("No graph history"); to.push(graphSnapshot(document)); Object.assign(document, graph);
            } else {
              const before = graphSnapshot(document);
              if (action.id === "fork") {
                const node = nodeSchema.parse(input.node), parents = z.array(z.string()).min(1).max(100).parse(input.parentIds);
                if (document.nodes.some(item => item.id === node.id) || parents.some(id => !document.nodes.some(item => item.id === id))) throw new Error("Invalid branch source");
                delete node.generatedHash; delete node.origin; document.nodes.push(node);
                for (const [order, source] of [...new Set(parents)].entries()) document.edges.push({ id: randomUUID(), source, target: node.id, kind: "structure", depth: "node", order, excluded: false });
              } else if (action.id === "node") {
                const node = nodeSchema.parse(input.node), index = document.nodes.findIndex(item => item.id === node.id);
                if (index >= 0) { const current = document.nodes[index]!; node.answer = current.answer; node.answerTruncated = current.answerTruncated; node.generatedHash = current.generatedHash; node.origin = current.origin; document.nodes[index] = node; }
                else { delete node.generatedHash; delete node.origin; document.nodes.push(node); }
              } else if (action.id === "removeNode") { document.nodes = document.nodes.filter(node => node.id !== input.nodeId); document.edges = document.edges.filter(edge => edge.source !== input.nodeId && edge.target !== input.nodeId); }
              else if (action.id === "edge") {
                const raw = input.edge as CanvasDocument["edges"][number], index = document.edges.findIndex(edge => edge.id === raw.id);
                if (index >= 0) document.edges[index] = raw; else document.edges.push(raw);
              } else if (action.id === "removeEdge") document.edges = document.edges.filter(edge => edge.id !== input.edgeId);
              else throw new Error("Unsupported canvas action");
              Object.assign(document, validateGraph(graphSnapshot(document))); document.undo.push(before); document.undo = document.undo.slice(-20); document.redo = [];
            }
          }
          document.revision++; document.updatedAt = Date.now();
        });
        changed();
      },
      async render(_request, context) {
        if (!context.projectId) throw new Error("Select a project");
        const documents = (await store.read()).documents.filter(item => item.projectId === context.projectId);
        const options = await host.scheduling!.options?.(context.projectId);
        const selected = selections.get(context.projectId);
        const document = documents.find(item => item.id === selected?.canvasId) ?? documents[0];
        const focusedNode = document?.nodes.find(node => node.id === selected?.nodeId);
        const previews: CanvasData["previews"] = {};
        if (document && focusedNode?.kind === "question") previews[focusedNode.id] = previewView(document, focusedNode.id);
        const part = exports.get(context.projectId);
        const data: CanvasData = { projectId: context.projectId, canvases: documents.map(({ id, title }) => ({ id, title })),
          documents: document ? [documentView(document, focusedNode?.id)] : [], ...(focusedNode ? { focusedNode } : {}),
          roles: (await roles(context.projectId)).map(({ id, name, enabled, selection }) => ({ id, name, enabled, ...(selection ? { selection } : {}) })), models: [...(options?.models ?? [])], previews,
          staleNodeIds: document ? staleNodes(document) : [], executionAvailable: !!host.scheduling!.snapshot && !!host.scheduling!.startRole,
          ...(part && part.canvasId === document?.id && part.revision === document.revision ? { exportPart: part } : {}),
          ...(histories.get(context.projectId) ? { history: histories.get(context.projectId) } : {}), ...(error ? { error } : {}) };
        return { title: "Thought canvas", data, children: [] };
      },
    }],
  };
};
