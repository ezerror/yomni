import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import { AGENT_RUNTIME_CONTRACT, type AgentRunInvocation, type PluginCommandDeclaration, type PluginSlotContribution } from "@yomni/contracts";
import type { ProjectSnapshot } from "@yomni/contracts/projects";
import {
  AGENT_SESSION_HISTORY_CONTRACT,
  AGENT_SESSION_HISTORY_OPEN_TOPIC,
  AGENT_SESSION_HISTORY_RESUME_COMMAND,
  type AgentSessionHistoryPresentation,
  MODEL_CLI_CATALOG_CONTRACT,
  MODEL_CLI_OPERATIONS_CONTRACT,
  MODEL_CLI_RUNTIME_CONTRACT,
  MODEL_CLI_TERMINAL_LAUNCH_CONTRACT,
  MODEL_CONNECTION_TASKS_CONTRACT,
} from "@yomni/contracts/model-cli";
import { modelInferenceService } from "@yomni/model-transport";
import manifest from "../yomni-manifest.json";
import { ModelCliOwner } from "./owner";
import { sessionHistoryPanel } from "./session-history-panel";
import { SessionHistory, type HistoryActionResult, type HistoryContext, type HistoryWorkspace } from "./session-history-service";
import { apiHarnessServices } from "./api-harness";
import { HandoffFiles } from "./protocols/handoff-files";
import { piContributions } from "./pi";
import { PiOwner } from "./pi/owner";
import { piStoragePath } from "./pi/storage";
import { piTerminalService } from "./pi/identity";
import { basename, dirname, join, relative } from "node:path";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import {
  RESOURCE_PROCESS_INVENTORY_CONTRACT,
  RESOURCE_PROCESS_INVENTORY_READ,
} from "@yomni/contracts/resource-usage";

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const piOwner: PiOwner = new PiOwner(
    host,
    (signal) => owner.findManagedTerminalExecutable("pi", signal),
    await piStoragePath(host.storagePath),
  );
  const owner = new ModelCliOwner(host, piOwner);
  const pendingPresentations = new Map<string, { presentation: AgentSessionHistoryPresentation; projectId: string; expires: number }>();
  const projects = (signal: AbortSignal) =>
    host.services?.historyProjects?.call("list", {}, { signal }) as Promise<ProjectSnapshot> | undefined;
  const history = new SessionHistory(undefined, () => host.invalidateUi?.(), async (signal, agents) =>
    agents.has("cursor") ? owner.cursorHistory(signal, async () =>
      (await projects(signal))?.items.filter(project => project.source === "local").map(project => project.id) ?? []) : []);
  const pi = piContributions(host, piOwner);
  owner.registerTerminalProvider(piTerminalService, pi.services[piTerminalService].methods.prepare.call);
  host.lifetime.defer(() => owner.close());
  host.lifetime.defer(() => history.close());
  await HandoffFiles.cleanAbandoned(join(host.storagePath, "handoffs"));
  await owner.publish();
  owner.startDiscovery();
  const workspaces = async (context: HistoryContext): Promise<HistoryWorkspace[]> => {
    const catalog = await projects(context.signal)?.catch(() => undefined);
    const entries: HistoryWorkspace[] = (catalog?.items ?? [])
      .filter((project) => project.source === "local")
      .map((project) => ({ path: project.path, projectId: project.id, projectName: project.name, resourceId: project.resourceId }));
    const project = entries.find((item) => item.projectId === context.projectId);
    if (project) {
      const listed = await host.services?.historyCommands?.call("execute", {
        id: "yomni.worktrees.list", input: {}, workspacePath: project.path,
      }, { projectId: project.projectId!, signal: context.signal })
        .catch(() => undefined) as { entries?: { path: string; branch?: string; resourceId?: string }[] } | undefined;
      for (const item of listed?.entries ?? []) {
        if (relative(project.path, item.path)) entries.push({
          path: item.path, projectId: project.projectId!, projectName: project.projectName,
          worktree: item.branch ?? basename(item.path), ...(item.resourceId ? { resourceId: item.resourceId } : {}),
        });
      }
    }
    return entries;
  };
  const canNavigate = !!host.services?.windowDelivery;
  const canBindWorkspace = !!host.services?.workspaceContext && host.grantedPermissions.has("yomni.app-workspaces.write");
  const queuePresentation = (presentation: AgentSessionHistoryPresentation, conversationId: string, projectId: string) => {
    const now = Date.now();
    for (const [id, entry] of pendingPresentations)
      if (entry.expires <= now) pendingPresentations.delete(id);
    pendingPresentations.set(conversationId, { presentation, projectId, expires: now + 25_000 });
  };
  const prepareTerminal = async (result: HistoryActionResult, context: HistoryContext, fork: boolean) => {
    const { launch, launchRecord: record, launchWorkspace: workspace, launchChatWorkspace: chatWorkspace } = result;
    const projectId = chatWorkspace?.projectId ?? workspace?.projectId ?? context.projectId;
    if (!launch || !record || !projectId) throw new Error("Open the original workspace before resuming.");
    let chatId = result.existingChat && await owner.findHistoryChat(record, projectId, context.signal);
    if (!chatId && chatWorkspace)
      chatId = await owner.openHistoryChat(record, true, { ...context, projectId });
    const linkedTicket = chatId && await owner.prepareLinkedHistoryTerminal(record, projectId, chatId, context.signal);
    let conversationId = chatId || (result.currentWorktree && context.sessionId) || undefined;
    if (!conversationId) {
      const service = host.services?.workspaceContext;
      if (!service || !workspace?.resourceId || !canBindWorkspace)
        throw new Error("Open the original workspace before resuming.");
      const client = new ConversationWorkspaceClient(service);
      const snapshot = await client.snapshot(projectId, [workspace.path]);
      conversationId = snapshot.usage[0]?.sessions[0] ?? (await client.createConversation(projectId, {
        resourceId: workspace.resourceId, path: workspace.path,
      })).sessionId;
    }
    context.signal.throwIfAborted();
    queuePresentation({
      mode: "terminal", linked: !!linkedTicket,
      ticket: linkedTicket || owner.prepareHistoryResume(launch, projectId, conversationId),
      title: record.entry.title ?? record.entry.agent,
      ...(fork ? {} : { historyKey: record.entry.key }),
    }, conversationId, projectId);
    return { conversationId, projectId };
  };
  const resumeDrag = manifest.declarations.provides.commands.find((command) =>
    command.id === AGENT_SESSION_HISTORY_RESUME_COMMAND) as PluginCommandDeclaration;
  return {
    commands: [{
      ...resumeDrag,
      async run(raw, execution) {
        const { key } = raw as { key: string };
        const { context } = execution;
        const delivery = host.services?.windowDelivery;
        if (!delivery) throw new Error("Open this action from the conversation workspace.");
        const [entries, chatSources] = await Promise.all([workspaces(context), owner.historyChatSources(context.signal)]);
        const resolved = { ...context, workspaces: entries, ...(chatSources ? { chatSources } : {}), canBindWorkspace, canNavigate };
        const result = await history.perform(key, "resume", resolved);
        const { conversationId, projectId } = await prepareTerminal(result, resolved, false);
        if (await delivery.call("deliver", {
          topic: AGENT_SESSION_HISTORY_OPEN_TOPIC, payload: { sessionId: conversationId, projectId },
        }, { signal: context.signal }) !== true)
          throw new Error("The conversation workspace could not be opened.");
        return { ok: true };
      },
    }],
    slotContributions: manifest.declarations.consumes.slots as PluginSlotContribution[],
    renderers: [sessionHistoryPanel(history, {
      ...(host.invalidateUi ? { background: { signal: host.signal, invalidate: () => host.invalidateUi?.() } } : {}),
      workspaces,
      prepareTerminal,
      queuePresentation,
      async jumpWorkspace(workspace, context) {
        const service = host.services?.workspaceContext;
        if (!service || !workspace.projectId || !workspace.resourceId)
          throw new Error("The original workspace is no longer registered.");
        const client = new ConversationWorkspaceClient(service);
        const snapshot = await client.snapshot(workspace.projectId, [workspace.path]);
        context.signal.throwIfAborted();
        return snapshot.usage[0]?.sessions[0] ?? (await client.createConversation(workspace.projectId, {
          resourceId: workspace.resourceId, path: workspace.path,
        })).sessionId;
      },
      canNavigate,
      chatSources: (signal) => owner.historyChatSources(signal),
      canBindWorkspace,
      findChat: (record, projectId, signal) => owner.resumeBoundHistoryChat(record, projectId, signal),
      openChat: (record, resume, context, modelId) => owner.openHistoryChat(record, resume, context, modelId),
      async reveal(path, context) {
        const shell = host.services?.shell;
        if (!shell) throw new Error("File manager unavailable");
        const result = await shell.call("openPath", { path: dirname(path) }, { signal: context.signal });
        if (result) throw new Error("File manager could not open this folder");
      },
      async openWorkspace(path, context) {
        const shell = host.services?.shell;
        if (!shell) throw new Error("File manager unavailable");
        const result = await shell.call("openPath", { path }, { signal: context.signal });
        if (result) throw new Error("File manager could not open the working directory");
      },
    })],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      ...pi.services,
      [`${host.pluginId}.inference`]: modelInferenceService((input, context) => owner.inference(input, context)),
      ...apiHarnessServices(host, owner),
      [`${host.pluginId}.session-history`]: {
        ...AGENT_SESSION_HISTORY_CONTRACT,
        methods: {
          takePresentation: {
            requiredPermissions: ["yomni.model-cli.read"],
            call: (_input, context) => {
              if (!context.sessionId) return null;
              const launch = pendingPresentations.get(context.sessionId);
              if (!launch || launch.projectId !== context.projectId) return null;
              pendingPresentations.delete(context.sessionId);
              return launch.expires > Date.now() ? launch.presentation : null;
            },
          },
          list: {
            requiredPermissions: ["yomni.model-cli.session-history.read"],
            call: async (_input, context) => {
              const result = await history.query({ scope: "all" }, context);
              const entries = [...result.entries];
              for (let offset = entries.length; offset < result.total; offset += 50)
                entries.push(...(await history.query({ scope: "all", offset }, context)).entries);
              return entries;
            },
          },
        },
      },
      [`${host.pluginId}.terminal-launch`]: {
        ...MODEL_CLI_TERMINAL_LAUNCH_CONTRACT,
        methods: {
          redeem: {
            requiredPermissions: ["yomni.model-cli.read", "yomni.process.spawn"],
            call: (input, context) => owner.terminalLaunch(input, context),
          },
        },
      },
      [`${host.pluginId}.resource-processes`]: {
        ...RESOURCE_PROCESS_INVENTORY_CONTRACT,
        methods: {
          list: {
            requiredPermissions: [RESOURCE_PROCESS_INVENTORY_READ],
            call: async () => owner.resourceProcesses(),
          },
        },
      },
      [`${host.pluginId}.catalog`]: {
        ...MODEL_CLI_CATALOG_CONTRACT,
        events: {
          discoveryChanged: {
            requiredPermissions: ["yomni.model-cli.read"],
            subscribe: (emit) => owner.onDiscoveryChanged(emit),
          },
        },
        methods: Object.fromEntries(
          ["adapters", "discover", "list", "profiles", "modelOptions", "checkVersion", "launchCatalog", "resolveLaunch", "resolveTerminalLaunch", "canReplaceInput"].map(
            (method) => [
              method,
              {
                requiredPermissions: method === "resolveTerminalLaunch"
                  ? ["yomni.model-cli.read", "yomni.process.spawn"]
                  : method === "canReplaceInput"
                    ? ["yomni.model-cli.read", "yomni.conversations.read"]
                    : ["yomni.model-cli.read"],
                call: (
                  input: unknown,
                  context: import("@yomni/contracts/plugin").ServiceCallContext,
                ) => owner.catalog(method, input, context),
              },
            ],
          ),
        ),
      },
      [`${host.pluginId}.operations`]: {
        ...MODEL_CLI_OPERATIONS_CONTRACT,
        methods: Object.fromEntries(
          ["save", "inspect", "login", "logout", "cancelLogin", "remove", "redeemResetCredit", "upgrade", "saveLaunchPreferences", "installAgent"].map(
            (method) => [
              method,
              {
                requiredPermissions: ["yomni.model-cli.write"],
                ...(method === "upgrade" ? { timeoutMs: 195_000 } : {}),
                ...(method === "installAgent" ? { timeoutMs: 240_000 } : {}),
                ...(method === "redeemResetCredit" ? { timeoutMs: 65_000 } : {}),
                call: (
                  input: unknown,
                  context: import("@yomni/contracts/plugin").ServiceCallContext,
                ) => owner.mutate(method, input, context),
              },
            ],
          ),
        ),
      },
      [`${host.pluginId}.runtime`]: {
        ...MODEL_CLI_RUNTIME_CONTRACT,
        methods: {
          run: {
            requiredPermissions: [
              "yomni.models.generate",
              "yomni.process.spawn",
            ],
            call: async () => {
              throw new Error("Use the native CLI event stream");
            },
            stream: (input, context) => owner.run(input, context),
          },
        },
      },
      [`${host.pluginId}.native-runtime`]: {
        ...AGENT_RUNTIME_CONTRACT,
        methods: {
          run: {
            timeoutMs: 0,
            requiredPermissions: ["yomni.models.generate", "yomni.process.spawn"],
            call: async () => {
              throw new Error("Use the native CLI event stream");
            },
            stream: (input, context) => owner.runNative(input as AgentRunInvocation, context),
          },
        },
      },
      [`${host.pluginId}.image-tasks`]: {
        ...MODEL_CONNECTION_TASKS_CONTRACT,
        methods: {
          list: {
            requiredPermissions: ["yomni.models.generate"],
            call: (_input, context) => owner.taskList(context),
          },
          run: {
            requiredPermissions: [
              "yomni.models.generate",
              "yomni.process.spawn",
            ],
            call: (input, context) => owner.task(input, context),
          },
        },
      },
    },
  };
};
