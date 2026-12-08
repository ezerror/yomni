import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import { AGENT_RUNTIME_CONTRACT, type AgentRunInvocation, type PluginCommandDeclaration, type PluginSlotContribution } from "@yomni/contracts";
import type { ProjectSnapshot } from "@yomni/contracts/projects";
import {
  AGENT_SESSION_HISTORY_CONTRACT,
  AGENT_SESSION_HISTORY_RESUME_COMMAND,
  MODEL_CLI_CATALOG_CONTRACT,
  MODEL_CLI_OPERATIONS_CONTRACT,
  MODEL_CLI_RUNTIME_CONTRACT,
  MODEL_CLI_TERMINAL_LAUNCH_CONTRACT,
  MODEL_CONNECTION_TASKS_CONTRACT,
} from "@yomni/contracts/model-cli";
import manifest from "../yomni-manifest.json";
import { ModelCliOwner } from "./owner";
import { sessionHistoryPanel } from "./session-history-panel";
import { SessionHistory, type HistoryWorkspace } from "./session-history-service";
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
  const owner = new ModelCliOwner(host);
  const history = new SessionHistory(undefined, () => host.invalidateUi?.());
  const pendingTerminals = new Map<string, { ticket: string; projectId: string | undefined; expires: number }>();
  const projects = (signal: AbortSignal) =>
    host.services?.historyProjects?.call("list", {}, { signal }) as Promise<ProjectSnapshot> | undefined;
  const pi = piContributions(host, new PiOwner(
    host,
    (signal) => owner.findManagedTerminalExecutable("pi", signal),
    await piStoragePath(host.storagePath),
  ));
  owner.registerTerminalProvider(piTerminalService, pi.services[piTerminalService].methods.prepare.call);
  host.lifetime.defer(() => owner.close());
  host.lifetime.defer(() => history.close());
  await HandoffFiles.cleanAbandoned(join(host.storagePath, "handoffs"));
  await owner.publish();
  owner.startDiscovery();
  const resumeDrag = manifest.declarations.provides.commands.find((command) =>
    command.id === AGENT_SESSION_HISTORY_RESUME_COMMAND) as PluginCommandDeclaration;
  return {
    commands: [{
      ...resumeDrag,
      async run(raw, execution) {
        const { key } = raw as { key: string };
        const { context } = execution;
        const result = await history.perform(key, "resume", context);
        if (!result.launch) throw new Error("This session cannot resume in the current workspace.");
        const ticket = owner.prepareHistoryResume(result.launch, context.projectId, context.sessionId || undefined);
        return execution.command.execute("yomni.terminal.open", { agentLaunchTicket: ticket });
      },
    }],
    slotContributions: manifest.declarations.consumes.slots as PluginSlotContribution[],
    renderers: [sessionHistoryPanel(history, {
      ...(host.invalidateUi ? { background: { signal: host.signal, invalidate: () => host.invalidateUi?.() } } : {}),
      async workspaces(context) {
        const catalog = await projects(context.signal)?.catch(() => undefined);
        const workspaces: HistoryWorkspace[] = (catalog?.items ?? [])
          .filter((project) => project.source === "local")
          .map((project) => ({ path: project.path, projectId: project.id, projectName: project.name, resourceId: project.resourceId }));
        const project = workspaces.find((item) => item.projectId === context.projectId);
        if (project) {
          const listed = await host.services?.historyCommands?.call("execute", {
            id: "yomni.worktrees.list", input: {}, workspacePath: project.path,
          }, { projectId: project.projectId!, signal: context.signal })
            .catch(() => undefined) as { entries?: { path: string; branch?: string; resourceId?: string }[] } | undefined;
          for (const item of listed?.entries ?? []) {
            if (relative(project.path, item.path)) workspaces.push({
              path: item.path, projectId: project.projectId!, projectName: project.projectName,
              worktree: item.branch ?? basename(item.path), ...(item.resourceId ? { resourceId: item.resourceId } : {}),
            });
          }
        }
        return workspaces;
      },
      ticket: (launch, projectId, sessionId) => owner.prepareHistoryResume(launch, projectId, sessionId),
      queueTerminal(ticket, conversationId, projectId) {
        const now = Date.now();
        for (const [id, entry] of pendingTerminals)
          if (entry.expires <= now) pendingTerminals.delete(id);
        pendingTerminals.set(conversationId, { ticket, projectId, expires: now + 25_000 });
      },
      async prepareTerminalWorkspace(workspace, context) {
        const service = host.services?.workspaceContext;
        if (!service || !workspace.resourceId || !workspace.projectId || (workspace.projectId !== context.projectId && !context.canNavigate))
          throw new Error("Open the original workspace before resuming.");
        return (await new ConversationWorkspaceClient(service).createConversation(workspace.projectId, {
          resourceId: workspace.resourceId, path: workspace.path,
        })).sessionId;
      },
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
      canNavigate: !!host.services?.windowDelivery,
      chatSources: (signal) => owner.historyChatSources(signal),
      canBindWorkspace: !!host.services?.workspaceContext && host.grantedPermissions.has("yomni.app-workspaces.write"),
      findChat: (record, projectId, signal) => owner.findHistoryChat(record, projectId, signal),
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
      ...apiHarnessServices(host, owner),
      [`${host.pluginId}.session-history`]: {
        ...AGENT_SESSION_HISTORY_CONTRACT,
        methods: {
          takeTerminalLaunch: {
            requiredPermissions: ["yomni.model-cli.read"],
            call: (_input, context) => {
              if (!context.sessionId) return null;
              const launch = pendingTerminals.get(context.sessionId);
              if (!launch || launch.projectId !== context.projectId) return null;
              pendingTerminals.delete(context.sessionId);
              return launch.expires > Date.now() ? launch.ticket : null;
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
          ["adapters", "discover", "list", "profiles", "modelOptions", "checkVersion", "launchCatalog", "resolveLaunch", "resolveTerminalLaunch"].map(
            (method) => [
              method,
              {
                requiredPermissions: method === "resolveTerminalLaunch"
                  ? ["yomni.model-cli.read", "yomni.process.spawn"]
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
