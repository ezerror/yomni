import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginContext } from "@yomni/contracts/plugin";
import { MANAGED_TERMINAL_CONTROL_CONTRACT } from "@yomni/contracts";
import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import { withWorkspaceEffects } from "./workspace-effects";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import manifest from "../yomni-manifest.json";
import { definePlugin } from "@yomni/plugin-sdk";
import { declaredTool, declaredTools } from "@yomni/plugin-sdk/agent";
import type { PluginModule } from "@yomni/plugin-sdk";
import type { ToolContext, ToolContribution } from "@yomni/plugin-sdk/agent";
import { randomUUID } from "node:crypto";
import {
  findAgentShell,
  terminalConfiguration,
  workingDirectory,
} from "./shell";
import { registerTerminalPresentation } from "./presentation";
import { TerminalSessions, sessionDefinition } from "./sessions";
import { InteractiveCommands } from "./interactive";
import { TerminalControl } from "./control";
import { registerTerminalPanel } from "./panel";
import { ConversationTerminals } from "./conversation-terminal";

type DomainPluginContext = PluginContext &
  AgentPluginCapabilities &
  DesktopPluginCapabilities;

const definition = declaredTool(manifest, "terminal_execute");
interface Plan {
  interactive: boolean;
  background: boolean;
  command: string;
  cwd: string;
  shell: string;
  timeout: number;
  description: string;
  session: string;
  project: string | undefined;
  root: string;
}
const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    workspaceServices(host);
    const sessions = new TerminalSessions(host);
    const interactive = new InteractiveCommands(host);
    const control = new TerminalControl(host);
    const conversationTerminals = new ConversationTerminals(host);
    const controlDefinitions = new Map(
      declaredTools(manifest)
        .filter((item) => item.id.startsWith("terminal_"))
        .map((item) => [item.id, item]),
    );
    const registered = await definePlugin<DomainPluginContext>((yomni) => {
      registerTerminalPanel(yomni, control, conversationTerminals);
      registerTerminalPresentation(yomni, sessions, interactive);
    }).activate(host);
    const plans = new Map<string, Plan>();
    let reservations = 0;
    host.signal.addEventListener("abort", () => plans.clear(), { once: true });
    const prepare = async (raw: unknown, context: ToolContext) => {
      const input = raw as {
        command: string;
        description: string;
        workingDirectory?: string;
        timeout?: number;
        background?: boolean;
        interactive?: boolean;
      };
      const configuration = terminalConfiguration(
        (await host.config?.read())?.values,
      );
      const shell = isRemotePath(context.workspacePath)
        ? "/bin/sh"
        : await findAgentShell(configuration);
      if (!shell || !context.workspacePath)
        throw new Error("Terminal unavailable");
      if (!input.command?.trim() || input.command.includes("\0"))
        throw new Error("Invalid command");
      if (input.interactive && input.background)
        throw new Error("interactive and background cannot be combined");
      if (plans.size >= 8)
        throw new Error("Too many pending terminal approvals");
      const cwd = await workingDirectory(
        context.workspacePath,
        input.workingDirectory,
      );
      if (!input.interactive && !host.tasks)
        throw new Error("Managed background runtime unavailable");
      context.signal.throwIfAborted();
      if (plans.size >= 8)
        throw new Error("Too many pending terminal approvals");
      const plan: Plan = {
        interactive: input.interactive === true,
        background: input.background === true,
        command: input.command,
        description: input.description,
        cwd,
        shell,
        timeout: input.timeout ?? (input.background ? Infinity : 1800000),
        session: context.sessionId,
        project: context.projectId,
        root: context.workspacePath,
      };
      const token = randomUUID();
      plans.set(token, plan);
      return {
        input: { token },
        executionTimeoutMs: plan.background ? 60000 : plan.timeout + 5000,
        preview: {
          command: plan.command,
          description: plan.description,
          cwd,
          shell,
          timeout: Number.isFinite(plan.timeout) ? plan.timeout : null,
          background: plan.background,
          interactive: plan.interactive,
        },
        dispose: () => {
          plans.delete(token);
        },
      };
    };
    return withWorkspaceEffects({
      ...registered,
      services: {
        ...(registered ? registered.services : undefined),
        "yomni.terminal.agent-control": {
          ...MANAGED_TERMINAL_CONTROL_CONTRACT,
          methods: {
            openConversation: {
              requiredPermissions: ["yomni.runs.schedule"],
              call(raw, context) {
                return conversationTerminals.open(context, (raw as { reveal?: boolean } | null)?.reveal === true);
              },
            },
            finish: {
              requiredPermissions: ["yomni.process.spawn"],
              timeoutMs: 0,
              call(raw, context) {
                const { panel, interrupt } = (raw ?? {}) as { panel?: unknown; interrupt?: unknown };
                if (typeof panel !== "string" || !panel || panel.length > 1024)
                  throw new Error("Choose an agent terminal.");
                return control.finishAgent(panel, context, interrupt === true);
              },
            },
          },
        },
      },
      settings: { commands: ["yomni.terminal.detect"] },
      promptSections: [
        {
          id: "yomni.terminal.ssh-workspace",
          provide: async (request) =>
            request.workspacePath?.startsWith("ssh://")
              ? "The current workspace is on an SSH server. Terminal commands run there using POSIX /bin/sh -lc. Use POSIX commands and workspace-relative paths; do not substitute a local desktop directory or infer the server OS from this desktop. Unrelated conversation work does not require reconnecting the server. Report a connection problem only when an operation needs remote files or commands."
              : undefined,
        },
      ],
      async sessionDeleted(event, signal) {
        control.deleteSession(event);
        interactive.deleteSession(event);
        for (const [id, plan] of plans)
          if (
            plan.session === event.sessionId &&
            plan.project === event.projectId
          )
            plans.delete(id);
        await sessions.deleteSession(event, signal);
        // There may also be shells from a prior desktop with no open panel.
        await host.command?.({ ...event, signal, runId: "" })
          .execute("yomni.process.release-retained", {});
      },
      tools: [
        {
          definition,
          isAvailable: (context) => !!context.workspacePath,
          prepare,
          async execute(raw, context) {
            const token = (raw as { token?: string }).token ?? "";
            const plan = plans.get(token);
            plans.delete(token);
            if (
              !plan ||
              plan.session !== context.sessionId ||
              plan.project !== context.projectId ||
              plan.root !== context.workspacePath
            )
              throw new Error("Invalid terminal approval");
            if (reservations + sessions.active >= 2)
              throw new Error("Terminal concurrency limit reached");
            reservations++;
            let reserved = true;
            try {
              if ((await workingDirectory(plan.root, plan.cwd)) !== plan.cwd)
                throw new Error("Working directory changed since approval");
              context.signal.throwIfAborted();
              if (plan.interactive)
                return await interactive.execute(
                  plan.shell,
                  plan.command,
                  plan.description,
                  plan.cwd,
                  plan.timeout,
                  context,
                );
              // start registers the managed job before its first await. Transfer
              // the startup reservation without counting that same job twice.
              reservations--;
              reserved = false;
              const started = await sessions.start(
                plan.shell,
                plan.command,
                plan.cwd,
                plan.timeout,
                context,
                plan.background,
              );
              if (plan.background) return started;
              return await sessions.complete(started.sessionId, context);
            } finally {
              if (reserved) reservations--;
            }
          },
        },
        {
          definition: sessionDefinition,
          isAvailable: (context) => !!context.workspacePath && !!host.tasks,
          async execute(input, context) {
            return sessions.execute(input, context);
          },
        },
        ...[
          "terminal_open",
          "terminal_send",
          "terminal_read",
          "terminal_resize",
          "terminal_wait",
          "terminal_close",
          "terminal_focus",
          "terminal_list",
        ].map(
          (id): ToolContribution => ({
            definition: controlDefinitions.get(id)!,
            isAvailable: (context) => !!context.workspacePath && !!host.panels,
            async execute(input, context) {
              switch (id) {
                case "terminal_open":
                  return control.open(input as never, context);
                case "terminal_send":
                  return control.send(input as never, context);
                case "terminal_read": {
                  const value = input as {
                    tabId?: string;
                    waitMs?: number;
                    cursor?: number;
                  };
                  if (value.waitMs)
                    await new Promise((resolve) =>
                      setTimeout(resolve, Math.min(60000, value.waitMs!)),
                    );
                  return control.read(value, context);
                }
                case "terminal_resize":
                  return control.resize(input as never, context);
                case "terminal_wait":
                  return control.wait(input as never, context);
                case "terminal_close":
                  return control.close(input as never, context);
                case "terminal_focus":
                  return control.focus(input as never, context);
                case "terminal_list":
                  return control.list(context);
                default:
                  throw new Error("Unknown terminal control tool");
              }
            },
          }),
        ),
      ],
    });
  };

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
