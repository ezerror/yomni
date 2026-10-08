import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { HistoryConversationPage, PluginModule, ToolContext } from "@modera/plugin-sdk";
import { CanvasStore, materialSourceSchema } from "./store";
import { restoreNativeDisplay, updateNativeDisplay } from "./native-display-history";
import type { NativeTranscript } from "./native-turns";
import { nativeTurns, nativeTurnTitle } from "./native-turns";
import { projectMap, turnKey } from "./project-map";
import { compileNativeContext, selectNativeContext, compileNativeDraftContext, selectNativeDraftContext, validateNativeReferences, validateNativeReferenceEdit, nativeExecutionLocks, graphContextTargets, type NativeAttachmentEvidence } from "./native-references";
import { archiveNativeCanvas, createNativeCanvas, deleteNativeCanvas, ensureNativeCanvas, renameNativeCanvas, selectNativeCanvas } from "./native-canvases";
import { NativeRoleTasks, type NativeRole } from "./native-role-tasks";
import { extractiveSummary, summaryPrompt, parseNodeSummary } from "./native-node-summary";
import { createDraftSchema, patchDraftSchema, cancelDraftSchema, commitDraftSchema, createNativeDraft, editNativeDraft, cancelNativeDraft, commitNativeDraft, syncNativeDraftMentions } from "./native-drafts";
import { nativeMaterialDifferences } from "./native-material-staleness";
import { matchNativeContextCapture, nativeContextHash, recordNativeContextCapture, type NativeContextCapture } from "./native-context-capture";
import { nativeContextTopology } from "./native-references";
import { nativeContextDifferences } from "./native-context-differences";
import { freeNativePosition, nativeLayoutSize } from "./native-layout";
import { nativeInheritedMaterials } from "./native-inherited-materials";

export const activate: PluginModule["activate"] = async host => {
  if (!host.history) throw new Error("Native history capability required");
  const store = new CanvasStore(join(host.storagePath, "canvas.json"));
  await store.initialize();
  const summaryRevision = (turn: { question: string; answer: string }) => createHash("sha256").update(JSON.stringify([turn.question, turn.answer])).digest("hex");
  const summariesInFlight = new Set<string>();
  const positionsSchema = z.array(z.object({ id: z.string().min(1).max(400), x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict()).max(1000);

  async function readTranscript(sessionId: string, context: ToolContext): Promise<NativeTranscript> {
    const messages = new Map<string, NativeTranscript["messages"][number]>();
    let cursor: string | undefined, revision = "", bytes = 0, pages = 0;
    let branch: NativeTranscript["branchedFrom"];
    let run: NativeTranscript["run"];
    let actor: NativeTranscript["actor"];
    do {
      context.signal.throwIfAborted();
      const page = await host.history!.execute({ action: "conversation", sessionId, ...(cursor ? { cursor } : {}) }, context) as HistoryConversationPage;
      if (revision && revision !== page.revision) throw new Error("History changed; refresh the canvas");
      revision = page.revision;
      branch = page.branchedFrom;
      run = page.run;
      actor = page.actor;
      for (const part of page.messages) {
        const previous = messages.get(part.id);
        if ((previous?.text.length ?? 0) !== part.offset) throw new Error("History segment missing");
        const text = (previous?.text ?? "") + part.text;
        const attachments = part.attachments ?? previous?.attachments;
        const model = part.model ?? previous?.model;
        const inputText = part.inputText ?? previous?.inputText;
        messages.set(part.id, { id: part.id, role: part.role, text, ...(inputText !== undefined ? { inputText } : {}), ...(part.inputTruncated || previous?.truncated ? { truncated: true } : {}), ...(model ? { model } : {}), ...(part.outcome ? { outcome: part.outcome } : {}), ...(attachments?.length ? { attachments } : {}) });
        bytes += part.text.length;
      }
      if (++pages > 100 || bytes > 1000000 || messages.size > 1000) throw new Error("Canvas history display exceeds budget");
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return { sessionId, messages: [...messages.values()], omittedMessages: 0, ...(actor ? { actor } : {}), ...(run ? { run } : {}), ...(branch ? { branchedFrom: branch } : {}) };
  }

  async function resolveNode(resourceId: string | undefined, context: ToolContext, includeCoverage = false) {
    const source = z.object({ canvasId: z.string().min(1).max(200), sessionId: z.string().min(1).max(200), messageId: z.string().min(1).max(200) }).strict().parse(JSON.parse(resourceId ?? "{}"));
    const canvas = (await store.read()).nativeCanvases?.find(item => item.id === source.canvasId && item.projectId === context.projectId);
    if (!canvas?.sessionIds.includes(source.sessionId) || canvas.archived) throw new Error("Node source unavailable in this project");
    const transcripts: NativeTranscript[] = [];
    let budget = 0;
    for (const sessionId of canvas.sessionIds) {
      const transcript = await readTranscript(sessionId, context);
      budget += transcript.messages.reduce((sum, message) => sum + message.text.length, 0);
      if (budget > 2000000) throw new Error("Project canvas context exceeds budget");
      transcripts.push(transcript);
    }
    const graph = projectMap(transcripts);
    const targetId = `${source.sessionId}:${source.messageId}`;
    const selected = new Set(selectNativeContext(graph.turns, graph.edges, canvas.references ?? [], targetId));
    if (nativeExecutionLocks(graph.turns, transcripts).some(id => selected.has(id))) throw new Error("Wait for native execution to finish before using its context");
    const attachments = new Map<string, NativeAttachmentEvidence>();
    const evidenceSchema = z.object({ attachment: z.object({ id: z.string(), name: z.string() }), text: z.string().max(1000000), revision: z.string().regex(/^[0-9a-f]{64}$/), truncated: z.boolean() });
    for (const turn of graph.turns.filter(turn => selected.has(turnKey(turn)))) {
      for (const attachment of turn.attachments ?? []) {
        context.signal.throwIfAborted();
        const parsed = evidenceSchema.safeParse(await host.history!.execute({ action: "attachment", sessionId: turn.sessionId, messageId: turn.id, attachmentId: attachment.id }, context));
        if (!parsed.success) throw new Error("Native attachment context is unavailable or invalid; file contents cannot be silently omitted");
        const result = parsed.data;
        if (result.attachment.id !== attachment.id) throw new Error("Native attachment context identity changed");
        attachments.set(JSON.stringify([turn.sessionId, turn.id, attachment.id]), { ...result.attachment, text: result.text, revision: result.revision, truncated: result.truncated });
      }
    }
    const materialIds = nativeInheritedMaterials(graph.edges, canvas.references ?? [], [{ source: targetId, depth: "full", excluded: false }], canvas.draftReceipts);
    const materials = new Map<string, Awaited<ReturnType<typeof resolveMaterial>>>();
    let contextLength = compileNativeContext(graph.turns, graph.edges, canvas.references ?? [], targetId, attachments).text.length;
    for (const id of materialIds) {
      const material = await resolveMaterial(JSON.stringify({ canvasId: canvas.id, attachmentId: id.slice("standalone:".length) }), context);
      contextLength += material.text.length + 2;
      if (contextLength > 40000) throw new Error("Node context exceeds budget");
      materials.set(id, material);
    }
    const body = (id: string) => {
      const ids = nativeInheritedMaterials(graph.edges, canvas.references ?? [], [{ source: id, depth: "full", excluded: false }], canvas.draftReceipts);
      const text = [compileNativeContext(graph.turns, graph.edges, canvas.references ?? [], id, attachments).text, ...ids.map(source => materials.get(source)!.text)].filter(Boolean).join("\n\n");
      if (text.length > 40000) throw new Error("Node context exceeds budget");
      return text;
    };
    const text = body(targetId);
    const consumedReferences: { providerId: string; resourceId: string; revision: string }[] = [];
    if (includeCoverage) for (const turn of graph.turns.filter(item => selected.has(turnKey(item)) && turnKey(item) !== targetId)) {
      const ancestry = selectNativeContext(graph.turns, graph.edges, canvas.references ?? [], turnKey(turn));
      if (!ancestry.every(id => selected.has(id))) continue;
      const ancestorMaterials = nativeInheritedMaterials(graph.edges, canvas.references ?? [], [{ source: turnKey(turn), depth: "full", excluded: false }], canvas.draftReceipts);
      if (!ancestorMaterials.every(id => materials.has(id))) continue;
      consumedReferences.push({ providerId: "modera.canvas.nodes", resourceId: JSON.stringify({ canvasId: canvas.id, sessionId: turn.sessionId, messageId: turn.id }), revision: nativeContextHash(body(turnKey(turn))) });
    }
    context.signal.throwIfAborted();
    const current = (await store.read()).nativeCanvases?.find(item => item.id === canvas.id && item.projectId === context.projectId && !item.archived);
    if (!current || JSON.stringify([current.sessionIds, current.references ?? [], current.materials ?? [], current.draftReceipts ?? []]) !== JSON.stringify([canvas.sessionIds, canvas.references ?? [], canvas.materials ?? [], canvas.draftReceipts ?? []])) throw new Error("Canvas context changed while compiling");
    return { resourceId: JSON.stringify(source), text, title: nativeTurnTitle(graph.turns.find(turn => turn.sessionId === source.sessionId && turn.id === source.messageId)!), revision: createHash("sha256").update(text).digest("hex"), truncated: false, ...(consumedReferences.length ? { consumedReferences } : {}) };
  }
  async function resolveMaterial(resourceId: string | undefined, context: ToolContext) {
    const source = z.object({ canvasId: z.string().min(1).max(200), attachmentId: z.string().uuid() }).strict().parse(JSON.parse(resourceId ?? "{}"));
    const available = async () => {
      context.signal.throwIfAborted();
      const canvas = (await store.read()).nativeCanvases?.find(item => item.id === source.canvasId && item.projectId === context.projectId && !item.archived);
      if (!canvas?.materials?.some(item => item.attachmentId === source.attachmentId)) throw new Error("Material source unavailable in this project canvas");
    };
    await available();
    const evidence = z.object({ attachment: z.object({ id: z.string().uuid(), name: z.string().min(1).max(255) }), text: z.string().max(1000000), revision: z.string().regex(/^[0-9a-f]{64}$/), truncated: z.boolean() }).parse(await host.history!.execute({ action: "material", attachmentId: source.attachmentId }, context));
    await available();
    if (evidence.attachment.id !== source.attachmentId || evidence.truncated || !evidence.text.trim()) throw new Error("Material context is unavailable or incomplete");
    const text = `Material: ${evidence.attachment.name}\nSource revision: ${evidence.revision}\n${evidence.text}`;
    if (text.length > 40000) throw new Error("Material context exceeds budget");
    return { resourceId: JSON.stringify(source), title: evidence.attachment.name, text, materialRevision: evidence.revision, revision: createHash("sha256").update(text).digest("hex"), truncated: false };
  }
  async function resolveDraft(resourceId: string | undefined, context: ToolContext) {
    const source = z.object({ canvasId: z.string().min(1).max(200), draftId: z.string().uuid(), revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict().parse(JSON.parse(resourceId ?? "{}"));
    const read = async () => {
      context.signal.throwIfAborted();
      const state = await store.read();
      const canvas = state.nativeCanvases?.find(item => item.id === source.canvasId && item.projectId === context.projectId && !item.archived);
      const draft = canvas?.drafts?.find(item => item.id === source.draftId);
      if (!canvas || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvas.id || !draft || draft.revision !== source.revision) throw new Error("Draft context changed; refresh and retry");
      return { canvas, draft };
    };
    const { canvas, draft } = await read();
    const snapshot = JSON.stringify([canvas.sessionIds, canvas.references ?? [], canvas.materials ?? [], canvas.draftReceipts ?? [], draft]);
    const transcripts: NativeTranscript[] = [];
    let budget = 0;
    for (const sessionId of canvas.sessionIds) {
      const transcript = await readTranscript(sessionId, context);
      budget += transcript.messages.reduce((sum, message) => sum + message.text.length, 0);
      if (budget > 2000000) throw new Error("Draft context exceeds history budget");
      transcripts.push(transcript);
    }
    const graph = projectMap(transcripts);
    const roots = draft.sources.filter(item => !item.source.startsWith("standalone:"));
    const selected = new Set(selectNativeDraftContext(graph.turns, graph.edges, canvas.references ?? [], roots));
    const activeMentions = (draft.mentions ?? []).filter(mention => draft.sources.some(item => item.source === mention.source && !item.excluded));
    const evidenceSelection = new Set(selected);
    for (const mention of activeMentions.filter(item => item.providerId === "modera.canvas.nodes")) {
      for (const id of selectNativeContext(graph.turns, graph.edges, canvas.references ?? [], mention.source)) evidenceSelection.add(id);
    }
    if (nativeExecutionLocks(graph.turns, transcripts).some(id => evidenceSelection.has(id))) throw new Error("Wait for native execution to finish before using its context");
    const attachments = new Map<string, NativeAttachmentEvidence>();
    const evidenceSchema = z.object({ attachment: z.object({ id: z.string(), name: z.string() }), text: z.string().max(1000000), revision: z.string().regex(/^[0-9a-f]{64}$/), truncated: z.boolean() });
    for (const turn of graph.turns.filter(item => evidenceSelection.has(turnKey(item)))) {
      for (const attachment of turn.attachments ?? []) {
        context.signal.throwIfAborted();
        const evidence = evidenceSchema.parse(await host.history!.execute({ action: "attachment", sessionId: turn.sessionId, messageId: turn.id, attachmentId: attachment.id }, context));
        if (evidence.attachment.id !== attachment.id) throw new Error("Draft attachment identity changed");
        attachments.set(JSON.stringify([turn.sessionId, turn.id, attachment.id]), { ...evidence.attachment, text: evidence.text, revision: evidence.revision, truncated: evidence.truncated });
      }
    }
    const materialIds = nativeInheritedMaterials(graph.edges, canvas.references ?? [], draft.sources, canvas.draftReceipts);
    const materialReads = new Set(materialIds);
    for (const mention of activeMentions.filter(item => item.providerId === "modera.canvas.nodes")) for (const id of nativeInheritedMaterials(graph.edges, canvas.references ?? [], [{ source: mention.source, depth: "full", excluded: false }], canvas.draftReceipts)) materialReads.add(id);
    const materials = new Map<string, Awaited<ReturnType<typeof resolveMaterial>>>();
    let materialBudget = 0;
    for (const id of materialReads) {
      if (!canvas.materials?.some(material => `standalone:${material.attachmentId}` === id)) throw new Error("Draft material source unavailable");
      const material = await resolveMaterial(JSON.stringify({ canvasId: canvas.id, attachmentId: id.slice("standalone:".length) }), context);
      materialBudget += material.text.length;
      if (materialBudget > 2000000) throw new Error("Draft material evidence exceeds budget");
      materials.set(id, material);
    }
    // Pins and sent context must be checked against the same captured native bodies.
    for (const mention of activeMentions.filter(item => item.providerId === "modera.canvas.nodes")) {
      const inherited = nativeInheritedMaterials(graph.edges, canvas.references ?? [], [{ source: mention.source, depth: "full", excluded: false }], canvas.draftReceipts);
      const text = [compileNativeContext(graph.turns, graph.edges, canvas.references ?? [], mention.source, attachments).text, ...inherited.map(id => materials.get(id)!.text)].filter(Boolean).join("\n\n");
      if (text.length > 40000) throw new Error("Mention source context exceeds budget");
      if (nativeContextHash(text) !== mention.revision) throw new Error("Mention source revision changed; review and add the reference again");
    }
    const capturedSources: NativeContextCapture["sources"] = graph.turns.filter(turn => selected.has(turnKey(turn))).map(turn => ({ source: turnKey(turn), kind: "node", revision: nativeContextHash(compileNativeDraftContext(graph.turns, graph.edges, canvas.references ?? [], [{ source: turnKey(turn), depth: "node", excluded: false }], attachments).text) }));
    const parts = [compileNativeDraftContext(graph.turns, graph.edges, canvas.references ?? [], roots, attachments).text];
    for (const source of materialIds) {
      const evidence = materials.get(source)!;
      const mention = activeMentions.find(item => item.source === source);
      if (mention && evidence.revision !== mention.revision) throw new Error("Mention source revision changed; review and add the reference again");
      parts.push(evidence.text);
      capturedSources.push({ source, kind: "material", revision: evidence.materialRevision });
    }
    const text = parts.filter(Boolean).join("\n\n").trimEnd();
    if (text.length > 40000) throw new Error("Draft context exceeds budget");
    const current = await read();
    if (snapshot !== JSON.stringify([current.canvas.sessionIds, current.canvas.references ?? [], current.canvas.materials ?? [], current.canvas.draftReceipts ?? [], current.draft])) throw new Error("Draft context changed while compiling");
    const capture: NativeContextCapture = { draftId: draft.id, revision: draft.revision, textHash: nativeContextHash(text), textLength: text.length, sources: capturedSources, roots: draft.sources, topologyHash: nativeContextHash(JSON.stringify(nativeContextTopology(graph.edges, canvas.references ?? [], draft.sources))) };
    if (!(current.canvas.contextCaptures ?? []).some(item => JSON.stringify(item) === JSON.stringify(capture))) await store.update(state => {
      context.signal.throwIfAborted();
      const target = state.nativeCanvases?.find(item => item.id === canvas.id && item.projectId === context.projectId && !item.archived);
      const activeDraft = target?.drafts?.find(item => item.id === draft.id);
      if (!target || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== target.id || !activeDraft || snapshot !== JSON.stringify([target.sessionIds, target.references ?? [], target.materials ?? [], target.draftReceipts ?? [], activeDraft])) throw new Error("Draft context changed before evidence capture");
      recordNativeContextCapture(target.contextCaptures ??= [], capture);
    });
    return { text, revision: createHash("sha256").update(text).digest("hex"), truncated: false };
  }
  const roleService = host.services?.["modera.subagents.roles"];
  const roleTasks = roleService && host.scheduling?.target && host.scheduling.prepare && host.scheduling.startRole
    ? new NativeRoleTasks(store, host.scheduling, async context => {
      const result = await roleService.call("catalog", {}, { projectId: context.projectId!, signal: context.signal }) as { roles: readonly NativeRole[] };
      context.signal.throwIfAborted();
      if (!Array.isArray(result.roles) || result.roles.length > 100) throw new Error("Agent role catalog unavailable");
      return result.roles;
    }, readTranscript, () => host.invalidateUi?.()) : undefined;
  return {
    async sessionDeleted(event, signal) {
      signal.throwIfAborted();
      await store.update(state => { signal.throwIfAborted(); state.nodeSummaries = state.nodeSummaries?.filter(item => item.projectId !== event.projectId || item.sessionId !== event.sessionId) ?? []; });
      host.invalidateUi?.();
    },
    async runCompleted(event, services) {
      if (event.outcome && event.outcome !== "completed") return;
      const signal = AbortSignal.any([host.signal, services.signal]);
      const member = (state: Awaited<ReturnType<CanvasStore["read"]>>) => state.nativeCanvases?.some(canvas => canvas.projectId === event.projectId && !canvas.archived && canvas.sessionIds.includes(event.sessionId));
      if (!member(await store.read())) return;
      const context = { projectId: event.projectId, sessionId: event.sessionId, runId: event.runId, signal } as ToolContext;
      const turn = nativeTurns(await readTranscript(event.sessionId, context)).at(-1);
      if (!turn || turn.running || turn.truncated || turn.answer.length < 400 || turn.answer.length > 10000) return;
      if (turn.outcome && turn.outcome !== "completed") return;
      if ([...event.messages].reverse().find(message => message.role === "user")?.id !== turn.id) return;
      const revision = summaryRevision(turn), key = JSON.stringify([event.projectId, event.sessionId, turn.id, revision]);
      if (summariesInFlight.has(key) || (await store.read()).nodeSummaries?.some(item => item.projectId === event.projectId && item.sessionId === event.sessionId && item.messageId === turn.id && item.revision === revision)) return;
      summariesInFlight.add(key);
      try {
        let summary = extractiveSummary(turn.question, turn.answer);
        const prompt = summaryPrompt(turn.question, turn.answer);
        if (prompt.length <= 16000) {
          try { summary = parseNodeSummary(await services.generate(prompt), turn.answer); }
          catch { signal.throwIfAborted(); }
        }
        signal.throwIfAborted();
        const latest = nativeTurns(await readTranscript(event.sessionId, context)).find(item => item.id === turn.id);
        if (!latest || latest.running || summaryRevision(latest) !== revision) return;
        await store.update(state => {
          signal.throwIfAborted();
          if (!member(state)) return;
          const remaining = (state.nodeSummaries ?? []).filter(item => item.projectId !== event.projectId || item.sessionId !== event.sessionId || item.messageId !== turn.id);
          state.nodeSummaries = [...remaining.slice(-1999), { projectId: event.projectId, sessionId: event.sessionId, messageId: turn.id, revision, summary }];
        });
        host.invalidateUi?.(event.sessionId);
      } finally { summariesInFlight.delete(key); }
    },
    composer: [{
    id: "modera.canvas.nodes", title: "Canvas nodes", kind: "mentionProvider", aliases: ["canvas", "node"], requiredPermissions: ["history.read", "storage.read"],
    async search(request, context) {
      const state = await store.read();
      const active = state.activeCanvases?.find(item => item.projectId === context.projectId);
      const canvas = state.nativeCanvases?.find(item => item.id === active?.canvasId && item.projectId === context.projectId);
      const items: { id: string; title: string; description: string }[] = [];
      if (!canvas) return { items };
      const query = request.query.toLocaleLowerCase();
      for (const sessionId of canvas.sessionIds) {
        const transcript = await readTranscript(sessionId, context);
        for (const turn of nativeTurns(transcript)) {
          if (transcript.branchedFrom?.inheritedUserMessageIds.includes(turn.id)) continue;
          if (!turn.question.toLocaleLowerCase().includes(query)) continue;
          items.push({ id: JSON.stringify({ canvasId: canvas.id, sessionId, messageId: turn.id }), title: nativeTurnTitle(turn), description: canvas.title });
          if (items.length >= 50) return { items };
        }
      }
      return { items };
    },
    async execute(request, context) {
      const resolved = await resolveNode(request.resourceId, context);
      return [{ type: "context", reference: { providerId: "modera.canvas.nodes", resourceId: resolved.resourceId, title: resolved.title || "Canvas node", revision: resolved.revision } }];
    },
    async resolve(request, context) {
      const { text, revision, truncated, consumedReferences } = await resolveNode(request.resourceId, context, true);
      return { text, revision, truncated, ...(consumedReferences ? { consumedReferences } : {}) };
    },
  }, {
    id: "modera.canvas.materials", title: "Canvas materials", kind: "mentionProvider", aliases: ["material", "file"], requiredPermissions: ["history.read", "storage.read"],
    async search(request, context) {
      const state = await store.read();
      const active = state.activeCanvases?.find(item => item.projectId === context.projectId);
      const canvas = state.nativeCanvases?.find(item => item.id === active?.canvasId && item.projectId === context.projectId && !item.archived);
      const items: { id: string; title: string; description: string }[] = [];
      const query = request.query.toLocaleLowerCase();
      for (const material of canvas?.materials ?? []) {
        context.signal.throwIfAborted();
        const metadata = z.object({ id: z.string().uuid(), name: z.string().min(1).max(255) }).parse(await host.history!.execute({ action: "material", attachmentId: material.attachmentId, mode: "metadata" }, context));
        if (metadata.id !== material.attachmentId) throw new Error("Material source identity changed");
        if (!metadata.name.toLocaleLowerCase().includes(query)) continue;
        items.push({ id: JSON.stringify({ canvasId: canvas!.id, attachmentId: metadata.id }), title: metadata.name.slice(0, 200), description: canvas!.title });
        if (items.length >= 50) break;
      }
      return { items };
    },
    async execute(request, context) {
      const source = await resolveMaterial(request.resourceId, context);
      return [{ type: "context", reference: { providerId: "modera.canvas.materials", resourceId: source.resourceId, title: source.title.slice(0, 200), revision: source.revision } }];
    },
    async resolve(request, context) {
      const { text, revision, truncated } = await resolveMaterial(request.resourceId, context);
      return { text, revision, truncated };
    },
  }, {
    id: "modera.canvas.drafts", title: "Canvas draft context", kind: "mentionProvider", requiredPermissions: ["history.read", "storage.read", "storage.write"],
    async search() { return { items: [] }; },
    async execute(request, context) {
      const resolved = await resolveDraft(request.resourceId, context);
      return [{ type: "context", reference: { providerId: "modera.canvas.drafts", resourceId: request.resourceId!, title: "Canvas draft context", revision: resolved.revision } }];
    },
    async resolve(request, context) { return resolveDraft(request.resourceId, context); },
  }], ui: [{
    id: "modera.canvas.workbench", slot: "workbench", frontend: "workbench",
    workbench: { title: "Thought canvas", icon: "waypoints", order: -105, locales: { "zh-CN": { title: "思维画布" } } },
    conversationView: { title: "Canvas", placement: "workbench", materials: true, nativeRequests: true, nativeComposer: true, draftCommitAction: "drafts.commit", draftStageAction: "drafts.stage", followupStageAction: "drafts.stage", draftReferencesAction: "drafts.references", materialDropAction: "materials.add", sessionMountAction: "sessions.mount", ...(roleTasks ? { roleTasks: true } : {}), locales: { "zh-CN": { title: "画布" } } },
    requiredPermissions: ["history.read", "storage.read", "storage.write", "models.generate", ...(roleTasks ? ["runs.schedule" as const, "runs.delegate" as const] : [])],
    ...(roleTasks ? { roleTasks: {
      catalog: (_request, context) => roleTasks.catalog(context),
      start: (input, _request, context) => roleTasks.start(input, context),
    } } : {}),
    actionLimits: { maxValueChars: 400000 }, actions: ["drafts.stage", "drafts.create", "drafts.patch", "drafts.references", "drafts.cancel", "drafts.commit", "sessions.mount", "materials.skip", "materials.auto", "materials.claim", "materials.attention", "materials.link", "materials.add", "materials.remove", "positions", "positions.ensure", "collapsed", "positions.scoped", "collapsed.scoped", "display.undo", "display.redo", "viewport.scoped", "references.set", "continuation.stage", "continuation.cancel", "canvas.create", "canvas.select", "canvas.rename", "canvas.archive", "canvas.delete"],
    async render(request, context) {
      if (!context.projectId) throw new Error("Select a project");
      let saved = await store.read();
      let map = saved.nativeCanvases?.find(item => item.projectId === context.projectId && item.id === saved.activeCanvases?.find(entry => entry.projectId === context.projectId)?.canvasId);
      const ownedElsewhere = saved.nativeCanvases?.some(item => item.projectId === context.projectId && item.id !== map?.id && item.sessionIds.includes(request.sessionId ?? ""));
      let mountSessionId = request.sessionId && !map?.sessionIds.includes(request.sessionId) && !ownedElsewhere ? request.sessionId : undefined;
      if (mountSessionId) {
        try { await host.history!.execute({ action: "conversation", sessionId: mountSessionId }, context); }
        catch (cause) {
          context.signal.throwIfAborted();
          if (!(cause instanceof Error) || cause.message !== "History source unavailable") throw cause;
          mountSessionId = undefined;
        }
      }
      if (!map || mountSessionId) {
        await store.update(state => {
          const current = ensureNativeCanvas(state, context.projectId!);
          if (mountSessionId && !current.sessionIds.includes(mountSessionId) && !state.nativeCanvases?.some(item => item.id !== current.id && item.projectId === context.projectId && item.sessionIds.includes(mountSessionId!))) {
            if (current.sessionIds.length >= 100) throw new Error("Maximum canvas conversations reached");
            current.sessionIds.push(mountSessionId);
            for (const position of state.nativeLayouts?.find(layout => layout.projectId === context.projectId && layout.sessionId === mountSessionId)?.positions ?? [])
              current.positions.push({ ...position, id: `${mountSessionId}:${position.id}` });
          }
        });
        saved = await store.read();
        map = saved.nativeCanvases!.find(item => item.id === saved.activeCanvases!.find(entry => entry.projectId === context.projectId)!.canvasId)!;
      }
      const transcripts: NativeTranscript[] = [], warnings: string[] = [];
      const roleStartup = saved.roleStartups?.find(item => item.canvasId === map!.id && item.projectId === context.projectId)?.startup;
      if (roleStartup?.state === "attention") warnings.push(`Role startup requires review: ${roleStartup.roleName}. ${roleStartup.error ?? ""}`);
      let budget = 0;
      for (const sessionId of map.sessionIds) {
        try {
          const transcript = await readTranscript(sessionId, context);
          budget += transcript.messages.reduce((sum, message) => sum + message.text.length, 0);
          if (budget > 2000000) throw new Error("Project canvas display exceeds budget");
          transcripts.push(transcript);
        } catch (cause) { warnings.push(cause instanceof Error && cause.message === "History source unavailable" ? `${sessionId}: History is unavailable. The conversation may have been deleted or moved to another project.` : `${sessionId}: ${String(cause)}`); }
      }
      const followupContexts: { sessionId: string; messageId: string; reference: { providerId: string; resourceId: string; title: string; revision: string } }[] = [];
      const graph = projectMap(transcripts);
      const executionLocks = new Set(nativeExecutionLocks(graph.turns, transcripts));
      const mountedMaterials = new Set((map.materials ?? []).map(item => item.attachmentId));
      const materialRevisions = new Map<string, string | undefined>();
      let materialBudget = 0;
      for (const source of map.materialSources ?? []) {
        if (!mountedMaterials.has(source.attachmentId) || materialRevisions.has(source.attachmentId)) continue;
        materialRevisions.set(source.attachmentId, undefined);
        if (materialBudget >= 2000000) continue;
        try {
          context.signal.throwIfAborted();
          const evidence = z.object({ attachment: z.object({ id: z.string().uuid() }), text: z.string().max(1000000), revision: z.string().regex(/^[a-f0-9]{64}$/), truncated: z.boolean() }).parse(await host.history!.execute({ action: "material", attachmentId: source.attachmentId }, context));
          materialBudget += evidence.text.length;
          if (evidence.attachment.id === source.attachmentId && !evidence.truncated && materialBudget <= 2000000) materialRevisions.set(source.attachmentId, evidence.revision);
        } catch { context.signal.throwIfAborted(); }
      }
      const materialDifferences = nativeMaterialDifferences(map.materialSources ?? [], mountedMaterials, materialRevisions);
      const nodeRevisions = new Map<string, string | undefined>(), topologyRevisions = new Map<string, string | undefined>();
      const byId = new Map(graph.turns.map(turn => [turnKey(turn), turn]));
      let evidenceBudget = 0;
      for (const receipt of map.draftReceipts ?? []) {
        if (!receipt.context) continue;
        const target = `${receipt.sessionId}:${receipt.messageId}`;
        const currentRoots = [
          ...(map.references ?? []).filter(edge => edge.target === target).map(({ source, depth, excluded }) => ({ source, depth, excluded })),
          ...receipt.context.roots.filter(source => source.source.startsWith("standalone:")),
        ];
        topologyRevisions.set(target, nativeContextHash(JSON.stringify(nativeContextTopology(graph.edges, map.references ?? [], currentRoots))));
        for (const source of receipt.context.sources.filter(source => source.kind === "node")) {
          if (nodeRevisions.has(source.source)) continue;
          nodeRevisions.set(source.source, undefined);
          const turn = byId.get(source.source);
          if (!turn || executionLocks.has(source.source) || turn.truncated || evidenceBudget >= 2000000) continue;
          try {
            const attachments = new Map<string, NativeAttachmentEvidence>();
            for (const attachment of turn.attachments ?? []) {
              context.signal.throwIfAborted();
              const evidence = z.object({ attachment: z.object({ id: z.string(), name: z.string() }), text: z.string().max(1000000), revision: z.string().regex(/^[a-f0-9]{64}$/), truncated: z.boolean() }).parse(await host.history!.execute({ action: "attachment", sessionId: turn.sessionId, messageId: turn.id, attachmentId: attachment.id }, context));
              evidenceBudget += evidence.text.length;
              if (evidenceBudget > 2000000) throw new Error("Source comparison exceeds evidence budget");
              attachments.set(JSON.stringify([turn.sessionId, turn.id, attachment.id]), { ...evidence.attachment, text: evidence.text, revision: evidence.revision, truncated: evidence.truncated });
            }
            const text = compileNativeDraftContext(graph.turns, graph.edges, map.references ?? [], [{ source: source.source, depth: "node", excluded: false }], attachments).text;
            nodeRevisions.set(source.source, nativeContextHash(text));
          } catch { context.signal.throwIfAborted(); }
        }
      }
      const mountedSourceNodes = new Set(byId.keys());
      for (const receipt of map.draftReceipts ?? []) for (const source of receipt.context?.sources ?? []) {
        if (source.kind !== "node" || byId.has(source.source)) continue;
        const sessionId = map.sessionIds.find(id => source.source.startsWith(`${id}:`));
        const loaded = transcripts.find(transcript => transcript.sessionId === sessionId);
        // Missing/partial history is not proof that a previously generated source was deleted.
        if (sessionId && (!loaded || loaded.omittedMessages > 0)) mountedSourceNodes.add(source.source);
      }
      const contextDifferences = nativeContextDifferences(map.draftReceipts ?? [], mountedSourceNodes, nodeRevisions, topologyRevisions);
      const nodeSummaries = graph.turns.filter(turn => !turn.running && !turn.truncated && turn.answer.length >= 400).map(turn => ({
        id: turnKey(turn),
        summary: saved.nodeSummaries?.find(item => item.projectId === context.projectId && item.sessionId === turn.sessionId && item.messageId === turn.id && item.revision === summaryRevision(turn))?.summary ?? extractiveSummary(turn.question, turn.answer),
      }));
      if (map.pendingContinuation) {
        const pending = map.pendingContinuation;
        const child = graph.edges.find(edge => edge.source === pending.source && !pending.knownNodeIds.includes(edge.target));
        if (child) map = await store.update(state => {
          const current = state.nativeCanvases!.find(item => item.id === map!.id && item.projectId === context.projectId)!;
          if (JSON.stringify(current.pendingContinuation) === JSON.stringify(pending)) {
            current.positions = [...current.positions.filter(position => position.id !== child.target), { id: child.target, x: pending.x, y: pending.y }];
            delete current.pendingContinuation;
          }
          return current;
        });
      }
      for (const target of graphContextTargets(graph.turns)) {
        const turn = graph.turns.find(item => turnKey(item) === target);
        if (!turn) { warnings.push("Reference target unavailable"); continue; }
        try {
          const resourceId = JSON.stringify({ canvasId: map.id, sessionId: turn.sessionId, messageId: turn.id });
          const selected = new Set(selectNativeContext(graph.turns, graph.edges, map.references ?? [], target));
          if ([...selected].some(id => executionLocks.has(id))) {
            followupContexts.push({ sessionId: turn.sessionId, messageId: turn.id, reference: { providerId: "modera.canvas.nodes", resourceId, title: nativeTurnTitle(turn) || "Canvas node", revision: "unavailable" } });
            continue;
          }
          const needsFiles = graph.turns.some(item => selected.has(turnKey(item)) && item.attachments?.length) || nativeInheritedMaterials(graph.edges, map.references ?? [], [{ source: target, depth: "full", excluded: false }], map.draftReceipts).length > 0;
          const compiled = needsFiles ? await resolveNode(resourceId, context) : (() => {
            const { text } = compileNativeContext(graph.turns, graph.edges, map.references ?? [], target);
            return { revision: createHash("sha256").update(text).digest("hex") };
          })();
          followupContexts.push({ sessionId: turn.sessionId, messageId: turn.id, reference: { providerId: "modera.canvas.nodes", resourceId, title: nativeTurnTitle(turn) || "Canvas node", revision: compiled.revision } });
        } catch (cause) {
          warnings.push(String(cause));
          followupContexts.push({ sessionId: turn.sessionId, messageId: turn.id, reference: { providerId: "modera.canvas.nodes", resourceId: JSON.stringify({ canvasId: map.id, sessionId: turn.sessionId, messageId: turn.id }), title: nativeTurnTitle(turn) || "Canvas node", revision: "unavailable" } });
        }
      }
      const composerDrafts = (map.drafts ?? []).map(draft => ({ id: draft.id, revision: draft.revision, reference: { providerId: "modera.canvas.drafts", resourceId: JSON.stringify({ canvasId: map.id, draftId: draft.id, revision: draft.revision }), title: "Canvas draft context" }, consumedReferences: (draft.mentions ?? []).map(({ providerId, resourceId, revision }) => ({ providerId, resourceId, revision })) }));
      return { title: "Thought canvas", conversationView: { workspaceKey: map.id, composerDrafts, hasContent: !!map.drafts?.length || !!map.materials?.length || transcripts.some(transcript => transcript.messages.some(message => message.role === "user")), followupContexts }, data: { contextDifferences, materialDifferences, draftReceipts: map.draftReceipts ?? [], drafts: map.drafts ?? [], nodeSummaries, autoSummarize: map.autoSummarize !== false, materialSources: map.materialSources ?? [], materials: map.materials ?? [], undoDepth: map.undoDisplay?.length ?? 0, redoDepth: map.redoDisplay?.length ?? 0, nativeConversation: true, projectId: context.projectId, canvasId: map.id, canvasTitle: map.title, viewport: map.viewport, pendingContinuation: map.pendingContinuation, references: map.references ?? [], canvases: saved.nativeCanvases!.filter(item => item.projectId === context.projectId).map(({ id, title, archived, updatedAt }) => ({ id, title, archived, updatedAt })), positions: map.positions, collapsedNodeIds: map.collapsedNodeIds ?? [], transcripts, warnings }, children: [] };
    },
    async act(action, context) {
      if (!context.projectId) throw new Error("Project canvas required");
      if (action.id === "drafts.stage") {
        const input = z.object({ canvasId: z.string().min(1).max(200), draftId: z.string().uuid(), sources: z.array(z.object({ sessionId: z.string().min(1).max(200), messageId: z.string().min(1).max(200) }).strict()).min(1).max(16), references: z.array(z.object({ providerId: z.enum(["modera.canvas.nodes", "modera.canvas.materials"]), resourceId: z.string().min(1).max(2000), revision: z.string().regex(/^[0-9a-f]{64}$/) }).strict()).max(16).optional() }).strict().parse(JSON.parse(action.value ?? "{}"));
        const state = await store.read();
        const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
        if (!canvas || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvas.id) throw new Error("Active canvas required for draft staging");
        const mentions: Parameters<typeof syncNativeDraftMentions>[1]["mentions"] = [];
        for (const reference of input.references ?? []) {
          const resolved = reference.providerId === "modera.canvas.nodes" ? await resolveNode(reference.resourceId, context) : await resolveMaterial(reference.resourceId, context);
          if (resolved.revision !== reference.revision) throw new Error("Mention source revision changed");
          const identity = JSON.parse(resolved.resourceId);
          if (identity.canvasId !== canvas.id) throw new Error("Mention source belongs to another canvas");
          const source = reference.providerId === "modera.canvas.nodes" ? `${identity.sessionId}:${identity.messageId}` : `standalone:${identity.attachmentId}`;
          if (mentions.some(mention => mention.source === source)) throw new Error("Duplicate follow-up source");
          mentions.push({ source, providerId: reference.providerId, resourceId: resolved.resourceId, revision: resolved.revision });
        }
        const transcripts: NativeTranscript[] = [];
        let budget = 0;
        for (const sessionId of canvas.sessionIds) {
          const transcript = await readTranscript(sessionId, context);
          budget += transcript.messages.reduce((sum, message) => sum + message.text.length, 0);
          if (budget > 2000000) throw new Error("Draft staging exceeds history budget");
          transcripts.push(transcript);
        }
        const graph = projectMap(transcripts), available = new Set([...graph.turns.map(turnKey), ...(canvas.materials ?? []).map(material => `standalone:${material.attachmentId}`)]);
        const sources = input.sources.map(source => ({ source: `${source.sessionId}:${source.messageId}`, depth: "full" as const, excluded: false }));
        const selected = new Set(selectNativeDraftContext(graph.turns, graph.edges, canvas.references ?? [], [...sources, ...mentions.filter(mention => !mention.source.startsWith("standalone:") && !sources.some(source => source.source === mention.source)).map(mention => ({ source: mention.source, depth: "full" as const, excluded: false }))]));
        if (nativeExecutionLocks(graph.turns, transcripts).some(id => selected.has(id))) throw new Error("Wait for native execution to finish before staging a follow-up");
        const origin = canvas.positions.find(position => position.id === sources[0]!.source) ?? graph.positions.get(sources[0]!.source)!;
        const existing = canvas.drafts?.find(draft => draft.id === input.draftId);
        const occupied = graph.turns.map(turn => ({ ...(canvas.positions.find(position => position.id === turnKey(turn)) ?? graph.positions.get(turnKey(turn))!), ...nativeLayoutSize("turn", turn.attachments?.length) }));
        for (const saved of canvas.positions.filter(item => item.id.startsWith("material:"))) occupied.push({ ...saved, ...nativeLayoutSize("material") });
        for (const material of canvas.materials ?? []) occupied.push({ ...(canvas.positions.find(position => position.id === `standalone:${material.attachmentId}`) ?? material), ...nativeLayoutSize("material") });
        for (const draft of canvas.drafts ?? []) if (draft.id !== input.draftId) occupied.push({ x: draft.x, y: draft.y, ...nativeLayoutSize("draft") });
        const position = existing ? { x: existing.x, y: existing.y } : freeNativePosition({ x: origin.x, y: origin.y + 440 }, nativeLayoutSize("draft"), occupied);
        const revision = JSON.stringify([canvas.sessionIds, canvas.references ?? [], canvas.positions, canvas.drafts ?? [], canvas.materials ?? []]);
        await store.update(saved => {
          context.signal.throwIfAborted();
          const current = saved.nativeCanvases?.find(item => item.id === canvas.id && item.projectId === context.projectId && !item.archived);
          if (!current || saved.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== current.id || revision !== JSON.stringify([current.sessionIds, current.references ?? [], current.positions, current.drafts ?? [], current.materials ?? []])) throw new Error("Canvas changed while staging");
          createNativeDraft(current, { canvasId: current.id, draftId: input.draftId, ...position, sources }, available);
          if (mentions.length) syncNativeDraftMentions(current, { canvasId: current.id, draftId: input.draftId, revision: 0, mentions });
          current.updatedAt = Date.now();
        });
        host.invalidateUi?.(); return;
      }
      if (action.id === "drafts.commit") {
        const input = commitDraftSchema.parse(JSON.parse(action.value ?? "{}"));
        const transcript = await readTranscript(input.sessionId, context);
        const question = transcript.messages.find(message => message.role === "user" && message.id === input.messageId && message.inputText !== undefined);
        if (!question || transcript.branchedFrom?.inheritedUserMessageIds.includes(input.messageId)) throw new Error("Exact compiled native draft question unavailable");
        await store.update(state => {
          context.signal.throwIfAborted();
          const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
          if (!canvas || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvas.id || state.nativeCanvases?.some(item => item.id !== canvas.id && item.projectId === context.projectId && item.sessionIds.includes(input.sessionId))) throw new Error("Draft receipt canvas changed");
          const candidates = (canvas.contextCaptures ?? []).filter(item => item.draftId === input.draftId && item.revision === input.revision);
          const capture = matchNativeContextCapture(candidates, input.draftId, input.revision, question.text);
          if (candidates.length && !capture) throw new Error("Native request does not match captured graph evidence; recover without resending");
          if (capture) {
            const draft = canvas.drafts?.find(item => item.id === input.draftId);
            if (!draft || JSON.stringify(draft.sources) !== JSON.stringify(capture.roots)) throw new Error("Captured draft sources changed");
            const materials = capture.sources.filter(item => item.kind === "material").map(item => ({ attachmentId: item.source.slice("standalone:".length), sessionId: input.sessionId, messageId: input.messageId, revision: item.revision }));
            if ((canvas.materialSources?.length ?? 0) + materials.length > 2000) throw new Error("Material provenance budget exceeded");
            canvas.materialSources = [...(canvas.materialSources ?? []), ...materials];
          }
          commitNativeDraft(canvas, input);
          if (capture) canvas.draftReceipts!.find(item => item.draftId === input.draftId)!.context = capture;
          canvas.contextCaptures = (canvas.contextCaptures ?? []).filter(item => item.draftId !== input.draftId);
          canvas.updatedAt = Date.now();
        });
        host.invalidateUi?.(); return;
      }
      if (action.id === "drafts.references") {
        const input = z.object({ canvasId: z.string().min(1).max(200), draftId: z.string().uuid(), revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), references: z.array(z.object({ providerId: z.enum(["modera.canvas.nodes", "modera.canvas.materials"]), resourceId: z.string().min(1).max(2000), revision: z.string().regex(/^[0-9a-f]{64}$/) }).strict()).max(16) }).strict().parse(JSON.parse(action.value ?? "{}"));
        const saved = await store.read();
        const canvas = saved.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
        const draft = canvas?.drafts?.find(item => item.id === input.draftId && item.revision === input.revision);
        if (!canvas || !draft || saved.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvas.id) throw new Error("Draft context changed; refresh and retry");
        const mentions: Parameters<typeof syncNativeDraftMentions>[1]["mentions"] = [];
        for (const reference of input.references) {
          const resolved = reference.providerId === "modera.canvas.nodes" ? await resolveNode(reference.resourceId, context) : await resolveMaterial(reference.resourceId, context);
          if (resolved.revision !== reference.revision) throw new Error("Mention source revision changed");
          const identity = JSON.parse(resolved.resourceId);
          if (identity.canvasId !== canvas.id) throw new Error("Mention source belongs to another canvas");
          const source = reference.providerId === "modera.canvas.nodes" ? `${identity.sessionId}:${identity.messageId}` : `standalone:${identity.attachmentId}`;
          const mention = { source, providerId: reference.providerId, resourceId: resolved.resourceId, revision: resolved.revision };
          const previous = mentions.find(item => item.source === source);
          if (previous && (previous.providerId !== mention.providerId || previous.resourceId !== mention.resourceId || previous.revision !== mention.revision)) throw new Error("Conflicting mention source identity");
          if (!previous) mentions.push(mention);
        }
        context.signal.throwIfAborted();
        await store.update(state => {
          context.signal.throwIfAborted();
          const current = state.nativeCanvases?.find(item => item.id === canvas.id && item.projectId === context.projectId && !item.archived);
          const currentDraft = current?.drafts?.find(item => item.id === draft.id);
          if (!current || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvas.id || !currentDraft || JSON.stringify([current.sessionIds, current.references, current.materials, currentDraft]) !== JSON.stringify([canvas.sessionIds, canvas.references, canvas.materials, draft])) throw new Error("Draft context changed while merging mentions");
          syncNativeDraftMentions(current, { canvasId: canvas.id, draftId: draft.id, revision: input.revision, mentions });
        });
        host.invalidateUi?.();
        return;
      }
      if (["drafts.create", "drafts.patch", "drafts.cancel"].includes(action.id)) {
        const value = JSON.parse(action.value ?? "{}");
        const input = action.id === "drafts.create" ? createDraftSchema.parse(value) : action.id === "drafts.patch" ? patchDraftSchema.parse(value) : cancelDraftSchema.parse(value);
        const saved = await store.read();
        const canvas = saved.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
        if (!canvas || !saved.activeCanvases?.some(item => item.projectId === context.projectId && item.canvasId === canvas.id)) throw new Error("Active canvas required for draft editing");
        const transcripts: NativeTranscript[] = [];
        if (action.id !== "drafts.cancel") for (const sessionId of canvas.sessionIds) transcripts.push(await readTranscript(sessionId, context));
        const available = new Set(projectMap(transcripts).turns.map(turnKey));
        for (const material of canvas.materials ?? []) available.add(`standalone:${material.attachmentId}`);
        const members = JSON.stringify([canvas.sessionIds, canvas.materials?.map(material => material.attachmentId) ?? []]);
        context.signal.throwIfAborted();
        await store.update(state => {
          context.signal.throwIfAborted();
          const current = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
          if (!current || !state.activeCanvases?.some(item => item.projectId === context.projectId && item.canvasId === current.id) || JSON.stringify([current.sessionIds, current.materials?.map(material => material.attachmentId) ?? []]) !== members) throw new Error("Canvas changed; refresh and retry");
          if (action.id === "drafts.create") createNativeDraft(current, createDraftSchema.parse(value), available);
          else if (action.id === "drafts.patch") editNativeDraft(current, patchDraftSchema.parse(value), available);
          else cancelNativeDraft(current, cancelDraftSchema.parse(value));
          current.updatedAt = Date.now();
        });
        host.invalidateUi?.(); return;
      }
      if (action.id === "roles.recover") {
        if (!roleTasks) throw new Error("Native role execution unavailable");
        const input = z.object({ canvasId: z.string().min(1).max(200) }).strict().parse(JSON.parse(action.value ?? "{}"));
        await roleTasks.recover(input.canvasId, context); return;
      }
      if (action.id === "sessions.mount") {
        const input = z.object({ canvasId: z.string().min(1).max(200), sessionIds: z.array(z.string().min(1).max(200)).min(1).max(8) }).strict().parse(JSON.parse(action.value ?? "{}"));
        if (new Set(input.sessionIds).size !== input.sessionIds.length) throw new Error("Duplicate conversation identity");
        const canvas = (await store.read()).nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
        if (!canvas) throw new Error("Canvas not found in this project");
        const loaded = new Map<string, NativeTranscript>(), visiting = new Set<string>();
        const collect = async (sessionId: string): Promise<void> => {
          context.signal.throwIfAborted();
          if (visiting.has(sessionId)) throw new Error("Native conversation ancestry contains a cycle");
          if (loaded.has(sessionId)) return;
          if (loaded.size + visiting.size >= 100) throw new Error("Maximum canvas conversations reached");
          visiting.add(sessionId);
          const transcript = await readTranscript(sessionId, context);
          if (!transcript.messages.some(message => message.role === "user")) throw new Error("Conversation has no native user messages");
          if (transcript.branchedFrom) await collect(transcript.branchedFrom.sessionId);
          visiting.delete(sessionId); loaded.set(sessionId, transcript);
        };
        for (const id of [...canvas.sessionIds, ...input.sessionIds]) await collect(id);
        const graph = projectMap([...loaded.values()]);
        validateNativeReferences(graph.turns.map(turnKey), graph.edges, canvas.references ?? []);
        context.signal.throwIfAborted();
        await store.update(state => {
          context.signal.throwIfAborted();
          const current = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
          if (!current || JSON.stringify([current.sessionIds, current.references]) !== JSON.stringify([canvas.sessionIds, canvas.references])) throw new Error("Canvas changed; refresh and retry");
          current.sessionIds = [...loaded.keys()]; current.updatedAt = Date.now();
        });
        host.invalidateUi?.(); return;
      }
      if (["materials.skip", "materials.auto", "materials.claim", "materials.attention"].includes(action.id)) {
        const materialAction = z.object({ canvasId: z.string().min(1).max(200), attachmentId: z.string().uuid() });
        const schema = action.id === "materials.auto" ? z.object({ canvasId: z.string().min(1).max(200), enabled: z.boolean() }).strict() : action.id === "materials.attention" ? materialAction.extend({ error: z.string().min(1).max(2000), source: materialSourceSchema.optional() }).strict() : materialAction.strict();
        const input = schema.parse(JSON.parse(action.value ?? "{}"));
        const source = "source" in input && input.source ? materialSourceSchema.parse(input.source) : undefined;
        if (source) {
          if (!("attachmentId" in input) || source.attachmentId !== input.attachmentId) throw new Error("Material receipt identity mismatch");
          await host.history!.execute({ action: "material", attachmentId: source.attachmentId, mode: "metadata" }, context);
          const transcript = await readTranscript(source.sessionId, context);
          if (!transcript.messages.some(message => message.id === source.messageId && message.role === "user")) throw new Error("Native material question unavailable");
        }
        await store.update(state => {
          const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
          if (!canvas) throw new Error("Canvas not found in this project");
          if ("enabled" in input) canvas.autoSummarize = input.enabled;
          else {
            const material = canvas.materials?.find(item => item.attachmentId === input.attachmentId);
            if (!material) throw new Error("Material source unavailable");
            if (action.id === "materials.claim") {
              if (canvas.autoSummarize === false || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvas.id || material.summary?.state !== "queued" || canvas.materials?.some(item => item.summary?.state === "claimed" || item.summary?.state === "attention")) throw new Error("Material summary not available");
              material.summary = { state: "claimed" };
            } else if (action.id === "materials.skip") {
              if (material.summary?.state === "claimed") throw new Error("Summary startup already claimed; review its execution first");
              if (material.summary?.state === "attention" && material.summary.source) throw new Error("Conversation already started; restore its source link first");
              if (material.summary?.state !== "queued" && material.summary?.state !== "attention") throw new Error("No pending automatic summary");
              delete material.summary;
            } else if ("error" in input && typeof input.error === "string") {
              if (source && !canvas.sessionIds.includes(source.sessionId) && state.nativeCanvases?.some(item => item.projectId === context.projectId && item.id !== canvas.id && item.sessionIds.includes(source.sessionId))) throw new Error("Native question belongs to another canvas");
              const previous = material.summary;
              if (previous?.state === "attention" && previous.source) {
                if (!source || previous.source.sessionId !== source.sessionId || previous.source.messageId !== source.messageId || previous.source.revision !== source.revision) throw new Error("Material recovery already pending");
              } else if (previous?.state !== "claimed" && !(source && (!previous || previous.state === "started"))) throw new Error("Material startup recovery unavailable");
              material.summary = { state: "attention", error: input.error, ...(source ? { source } : {}) };
            }
          }
          canvas.updatedAt = Date.now();
        });
        host.invalidateUi?.(); return;
      }
      if (action.id === "materials.link") {
        const input = materialSourceSchema.extend({ canvasId: z.string().min(1).max(200) }).strict().parse(JSON.parse(action.value ?? "{}"));
        await host.history!.execute({ action: "material", attachmentId: input.attachmentId, mode: "metadata" }, context);
        const transcript = await readTranscript(input.sessionId, context);
        if (!transcript.messages.some(message => message.id === input.messageId && message.role === "user")) throw new Error("Native material question unavailable");
        await store.update(state => {
          const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!canvas || canvas.archived || !canvas.materials?.some(material => material.attachmentId === input.attachmentId)) throw new Error("Material source unavailable in this project canvas");
          if (!canvas.sessionIds.includes(input.sessionId) && state.nativeCanvases?.some(item => item.projectId === context.projectId && item.id !== canvas.id && item.sessionIds.includes(input.sessionId))) throw new Error("Native question belongs to another canvas");
          const sources = canvas.materialSources ??= [];
          const material = canvas.materials.find(material => material.attachmentId === input.attachmentId)!;
          const recovery = material.summary?.state === "attention" ? material.summary.source : undefined;
          const heal = () => {
            if (material.summary?.state === "claimed" || recovery && recovery.sessionId === input.sessionId && recovery.messageId === input.messageId && recovery.revision === input.revision) material.summary = { state: "started", sessionId: input.sessionId, messageId: input.messageId };
          };
          const existing = sources.find(source => source.attachmentId === input.attachmentId && source.sessionId === input.sessionId && source.messageId === input.messageId);
          if (existing) { if (existing.revision !== input.revision) throw new Error("Material source revision conflict"); heal(); canvas.updatedAt = Date.now(); return; }
          if (sources.length >= 2000 || (!canvas.sessionIds.includes(input.sessionId) && canvas.sessionIds.length >= 100)) throw new Error("Canvas source limit reached");
          if (!canvas.sessionIds.includes(input.sessionId)) canvas.sessionIds.push(input.sessionId);
          sources.push({ attachmentId: input.attachmentId, sessionId: input.sessionId, messageId: input.messageId, revision: input.revision });
          const targetId = `${input.sessionId}:${input.messageId}`;
          if (!canvas.positions.some(position => position.id === targetId) && canvas.positions.length < 1000) {
            const origin = canvas.positions.find(position => position.id === `standalone:${input.attachmentId}`) ?? material;
            const position = { id: targetId, x: origin.x, y: origin.y + 230 };
            const occupied = [...canvas.positions.map(item => ({ ...item, height: item.id.startsWith("standalone:") ? 200 : 440 })), ...canvas.materials.map(item => ({ ...(canvas.positions.find(position => position.id === `standalone:${item.attachmentId}`) ?? item), height: 200 }))];
            for (let attempt = 0; attempt < 1000; attempt++) {
              const collision = occupied.find(item => Math.abs(item.x - position.x) < 430 && position.y < item.y + item.height && position.y + 440 > item.y);
              if (!collision) break;
              position.x = collision.x + 430;
            }
            if (position.x <= 100000 && position.y <= 100000) canvas.positions.push(position);
          }
          heal();
          canvas.updatedAt = Date.now();
        });
        host.invalidateUi?.();
        return;
      }
      if (action.id === "materials.remove") {
        const input = z.object({ canvasId: z.string().min(1).max(200), attachmentId: z.string().uuid() }).strict().parse(JSON.parse(action.value ?? "{}"));
        await store.update(state => {
          const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!canvas || canvas.archived) throw new Error("Canvas not found in this project");
          canvas.materials = (canvas.materials ?? []).filter(item => item.attachmentId !== input.attachmentId);
          // Keep generation provenance so old answers can report removed evidence.
          const id = `standalone:${input.attachmentId}`;
          canvas.positions = canvas.positions.filter(item => item.id !== id);
          for (const entry of [...(canvas.undoDisplay ?? []), ...(canvas.redoDisplay ?? [])]) entry.positions = entry.positions.filter(item => item.id !== id);
          canvas.updatedAt = Date.now();
        });
        host.invalidateUi?.();
        return;
      }
      if (action.id === "materials.add") {
        const input = z.object({ canvasId: z.string().min(1).max(200), attachmentIds: z.array(z.string().uuid()).min(1).max(8), x: z.number().finite().min(-100000).max(97000), y: z.number().finite().min(-100000).max(100000) }).strict().parse(JSON.parse(action.value ?? "{}"));
        if (new Set(input.attachmentIds).size !== input.attachmentIds.length) throw new Error("Duplicate material identity");
        await store.update(state => {
          const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!canvas || canvas.archived) throw new Error("Canvas not found in this project");
          const materials = canvas.materials ??= [];
          const newIds = input.attachmentIds.filter(id => !materials.some(item => item.attachmentId === id));
          if (materials.length + newIds.length > 1000) throw new Error("Maximum canvas materials reached");
          newIds.forEach((attachmentId, index) => materials.push({ attachmentId, x: input.x + index * 340, y: input.y, ...(canvas.autoSummarize !== false ? { summary: { state: "queued" as const } } : {}) }));
          if (newIds.length) canvas.updatedAt = Date.now();
        });
        host.invalidateUi?.();
        return;
      }
      if (action.id === "display.undo" || action.id === "display.redo") {
        const input = z.object({ canvasId: z.string().min(1).max(200) }).strict().parse(JSON.parse(action.value ?? "{}"));
        const canvas = (await store.read()).nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
        if (!canvas || canvas.archived) throw new Error("Canvas not found in this project");
        const direction = action.id === "display.undo" ? "undo" : "redo";
        const next = (direction === "undo" ? canvas.undoDisplay : canvas.redoDisplay)?.at(-1);
        if (!next) return;
        const revision = JSON.stringify([canvas.sessionIds, canvas.positions, canvas.collapsedNodeIds, canvas.references, canvas.undoDisplay, canvas.redoDisplay]);
        if (next.references !== undefined && JSON.stringify(next.references) !== JSON.stringify(canvas.references ?? [])) {
          const transcripts: NativeTranscript[] = [];
          for (const sessionId of canvas.sessionIds) transcripts.push(await readTranscript(sessionId, context));
          const graph = projectMap(transcripts);
          validateNativeReferenceEdit(graph.turns.map(turnKey), graph.edges, canvas.references ?? [], next.references, nativeExecutionLocks(graph.turns, transcripts));
        }
        await store.update(state => {
          const current = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!current || current.archived || JSON.stringify([current.sessionIds, current.positions, current.collapsedNodeIds, current.references, current.undoDisplay, current.redoDisplay]) !== revision) throw new Error("Canvas changed; refresh and retry");
          restoreNativeDisplay(current, direction);
        });
        host.invalidateUi?.();
        return;
      }
      if (action.id === "continuation.cancel") {
        const input = z.object({ canvasId: z.string().min(1).max(200) }).strict().parse(JSON.parse(action.value ?? "{}"));
        await store.update(state => {
          const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!canvas) throw new Error("Canvas not found in this project");
          delete canvas.pendingContinuation;
        });
        host.invalidateUi?.(); return;
      }
      if (action.id === "continuation.stage") {
        const input = z.object({ canvasId: z.string().min(1).max(200), source: z.string().min(1).max(400), x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict().parse(JSON.parse(action.value ?? "{}"));
        const canvas = (await store.read()).nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
        if (!canvas) throw new Error("Canvas not found in this project");
        const transcripts: NativeTranscript[] = [];
        for (const sessionId of canvas.sessionIds) transcripts.push(await readTranscript(sessionId, context));
        const graph = projectMap(transcripts), knownNodeIds = graph.turns.map(turnKey);
        if (!knownNodeIds.includes(input.source)) throw new Error("Continuation source unavailable");
        await store.update(state => {
          const current = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!current) throw new Error("Canvas not found in this project");
          current.pendingContinuation = { source: input.source, x: input.x, y: input.y, knownNodeIds };
        });
        host.invalidateUi?.(); return;
      }
      if (action.id === "references.set") {
        const input = z.object({ canvasId: z.string().min(1).max(200), references: z.array(z.object({ source: z.string().min(1).max(400), target: z.string().min(1).max(400), depth: z.enum(["node", "full"]), excluded: z.boolean() }).strict()).max(2000) }).strict().parse(JSON.parse(action.value ?? "{}"));
        const before = await store.read();
        const canvas = before.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
        if (!canvas || canvas.archived || before.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== canvas.id) throw new Error("Canvas not active in this project");
        const transcripts: NativeTranscript[] = [];
        for (const sessionId of canvas.sessionIds) transcripts.push(await readTranscript(sessionId, context));
        const graph = projectMap(transcripts);
        validateNativeReferenceEdit(graph.turns.map(turnKey), graph.edges, canvas.references ?? [], input.references, nativeExecutionLocks(graph.turns, transcripts));
        await store.update(state => {
          const target = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!target || state.activeCanvases?.find(item => item.projectId === context.projectId)?.canvasId !== target.id || JSON.stringify(target.sessionIds) !== JSON.stringify(canvas.sessionIds) || JSON.stringify(target.references ?? []) !== JSON.stringify(canvas.references ?? [])) throw new Error("Canvas changed; refresh and retry");
          if (target.archived) throw new Error("Canvas not found in this project");
          updateNativeDisplay(target, { references: input.references });
        });
        host.invalidateUi?.(); return;
      }
      if (action.id.startsWith("canvas.")) {
        const input = z.object({ canvasId: z.string().min(1).max(200).optional(), title: z.string().min(1).max(200).optional(), archived: z.boolean().optional() }).strict().parse(JSON.parse(action.value ?? "{}"));
        await store.update(state => {
          ensureNativeCanvas(state, context.projectId!);
          if (action.id === "canvas.create") { createNativeCanvas(state, context.projectId!, input.title); return; }
          if (!input.canvasId) throw new Error("Canvas identity required");
          if (action.id === "canvas.select") selectNativeCanvas(state, context.projectId!, input.canvasId);
          else if (action.id === "canvas.rename" && input.title) renameNativeCanvas(state, context.projectId!, input.canvasId, input.title);
          else if (action.id === "canvas.archive" && input.archived !== undefined) archiveNativeCanvas(state, context.projectId!, input.canvasId, input.archived);
          else if (action.id === "canvas.delete") deleteNativeCanvas(state, context.projectId!, input.canvasId);
          else throw new Error("Invalid canvas action");
        });
        host.invalidateUi?.();
        return;
      }
      if (action.id === "positions.ensure") {
        const input = z.object({ canvasId: z.string().min(1).max(200), value: positionsSchema }).strict().parse(JSON.parse(action.value ?? "{}"));
        if (new Set(input.value.map(item => item.id)).size !== input.value.length) throw new Error("Duplicate node identity");
        const saved = await store.read();
        const canvas = saved.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId && !item.archived);
        if (!canvas) throw new Error("Canvas not found in this project");
        const allowed = new Set<string>((canvas.materials ?? []).map(item => `standalone:${item.attachmentId}`));
        for (const sessionId of canvas.sessionIds) for (const turn of nativeTurns(await readTranscript(sessionId, context))) {
          allowed.add(turnKey(turn));
          for (const attachment of turn.attachments ?? []) allowed.add(`material:${turnKey(turn)}:${attachment.id}`);
        }
        if (input.value.some(item => !allowed.has(item.id))) throw new Error("Layout source unavailable in this canvas");
        context.signal.throwIfAborted();
        await store.update(state => {
          context.signal.throwIfAborted();
          const current = state.nativeCanvases?.find(item => item.id === canvas.id && item.projectId === context.projectId && !item.archived);
          if (!current || JSON.stringify([current.sessionIds, current.materials]) !== JSON.stringify([canvas.sessionIds, canvas.materials])) throw new Error("Canvas changed while saving automatic layout");
          const missing = input.value.filter(item => !current.positions.some(saved => saved.id === item.id));
          if (current.positions.length + missing.length > 1000) throw new Error("Canvas layout exceeds budget");
          current.positions.push(...missing);
        });
        host.invalidateUi?.();
        return;
      }
      if (action.id === "viewport.scoped") {
        const input = z.object({ canvasId: z.string().min(1).max(200), value: z.object({ x: z.number().finite().min(-1000000).max(1000000), y: z.number().finite().min(-1000000).max(1000000), zoom: z.number().finite().min(0.2).max(2) }).strict() }).strict().parse(JSON.parse(action.value ?? "{}"));
        await store.update(state => {
          const canvas = state.nativeCanvases?.find(item => item.id === input.canvasId && item.projectId === context.projectId);
          if (!canvas) throw new Error("Canvas not found in this project");
          canvas.viewport = input.value;
        });
        return;
      }
      if (!["positions", "collapsed", "positions.scoped", "collapsed.scoped"].includes(action.id)) throw new Error("Invalid canvas action");
      const scoped = action.id.endsWith(".scoped");
      const parsed = JSON.parse(action.value ?? "[]");
      const envelope = scoped ? z.object({ canvasId: z.string().min(1).max(200), value: z.unknown() }).strict().parse(parsed) : undefined;
      const target = (state: Awaited<ReturnType<CanvasStore["read"]>>) => {
        if (!envelope) return ensureNativeCanvas(state, context.projectId!);
        const map = state.nativeCanvases?.find(item => item.id === envelope.canvasId && item.projectId === context.projectId);
        if (!map) throw new Error("Canvas not found in this project");
        return map;
      };
      if (action.id.startsWith("collapsed")) {
        const ids = z.array(z.string().min(1).max(400)).max(1000).parse(envelope ? envelope.value : parsed);
        await store.update(state => {
          const map = target(state);
          if (!map) throw new Error("Project canvas unavailable");
          updateNativeDisplay(map, { collapsedNodeIds: [...new Set(ids)] });
        });
        host.invalidateUi?.();
        return;
      }
      const positions = positionsSchema.parse(envelope ? envelope.value : parsed);
      if (new Set(positions.map(position => position.id)).size !== positions.length) throw new Error("Duplicate node identity");
      await store.update(state => {
        const map = target(state);
        if (!map) throw new Error("Project canvas unavailable");
        updateNativeDisplay(map, { positions });
      });
      host.invalidateUi?.();
    },
  }] };
};
