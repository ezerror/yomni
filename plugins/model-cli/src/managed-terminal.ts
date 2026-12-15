import { mkdir } from "node:fs/promises";
import {
  MANAGED_TERMINAL_PROVIDER_CONTRACT,
  terminalHandoffError,
  type AgentLaunchApprovalMode,
  type ManagedTerminalAgentLaunch,
  type ManagedTerminalProviderRequest,
  type ModelSelection,
} from "@yomni/contracts";
import type {
  PluginContext,
  ServiceBinding,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  codexApiProviderConfig,
  codexModelTokenEnv,
} from "./adapters/codex-api-provider";
import {
  codexAccountHome,
  inheritedCodexAccountKeys,
  inheritedCodexSessionKeys,
} from "./adapters/codex-launch-environment";
import { leaseApiModel } from "./api-harness";
import { applyCodexTerminalModel } from "./codex-terminal-model";
import type { ConnectionService } from "./connection-service";
import { prepareCodexTerminalHandoff } from "./codex-terminal-handoff";
import { codexTerminalArgs } from "./adapters/codex-permissions";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";

export interface ManagedTerminalTarget {
  readonly name: string;
  readonly executable?: string | undefined;
  readonly args: readonly string[];
  readonly provider?: ServiceBinding | undefined;
  readonly continueConversation?: boolean | undefined;
  readonly approvalMode?: AgentLaunchApprovalMode;
}

export type ManagedTerminalProvider = (
  input: ManagedTerminalProviderRequest,
  context: ServiceCallContext,
) => Promise<ManagedTerminalAgentLaunch>;

export function terminalProviderAvailable(
  host: PluginContext,
  binding: ServiceBinding,
): boolean {
  const entry = host.catalog?.list(binding.provider).find(
    (value) => value.manifest.id === binding.provider,
  );
  const offer = entry?.manifest.provides?.[binding.service];
  return Boolean(
    host.selectService &&
    entry?.enabled &&
    (entry.available || entry.demandable) &&
    offer?.contract === MANAGED_TERMINAL_PROVIDER_CONTRACT.contract &&
    offer.apiVersion === MANAGED_TERMINAL_PROVIDER_CONTRACT.apiVersion &&
    offer.transport === MANAGED_TERMINAL_PROVIDER_CONTRACT.transport,
  );
}

export async function prepareManagedTerminal(
  host: PluginContext,
  connections: ConnectionService,
  target: ManagedTerminalTarget,
  selection: ModelSelection,
  context: ServiceCallContext,
  lifetime: AbortSignal,
  localProvider?: ManagedTerminalProvider,
): Promise<ManagedTerminalAgentLaunch> {
  if (target.provider) {
    const input: ManagedTerminalProviderRequest = {
      selection,
      lifetime,
      ...(target.executable ? { executable: target.executable } : {}),
      ...(target.continueConversation ? { continueConversation: true } : {}),
    };
    if (localProvider) return localProvider(input, context);
    if (!terminalProviderAvailable(host, target.provider))
      throw terminalHandoffError("TERMINAL_UNAVAILABLE", "The selected agent terminal provider is unavailable");
    const scope = {
      signal: context.signal,
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    };
    const provider = await host.selectService!(
      "terminalProvider",
      target.provider,
      scope,
    );
    return provider.call("prepare", input, scope) as Promise<ManagedTerminalAgentLaunch>;
  }
  const executable = target.executable;
  if (!executable)
    throw terminalHandoffError("TERMINAL_EXECUTABLE", "Install Codex or configure its executable path");
  if (target.continueConversation && !selection.harness) {
    const connection = await connections.store.get(selection.profileId);
    if (!connection.enabled || connection.adapterId !== "codex")
      throw terminalHandoffError("TERMINAL_CONNECTION", "Enable the selected native Codex connection.");
    const native = connections.resolveAgentExecutable(executable);
    const env: Record<string, string | null> = { ...native.env };
    for (const key of inheritedCodexSessionKeys()) env[key] = null;
    const home = codexAccountHome(connections.store.root, connection);
    if (home) {
      await mkdir(home, { recursive: true });
      for (const key of inheritedCodexAccountKeys()) env[key] = null;
      env.CODEX_HOME = home;
    }
    return prepareCodexTerminalHandoff(host, connections, selection, context, lifetime, executable, {
      name: target.name, executable: native.executable, args: native.args, env,
    }, target.args, target.approvalMode ?? "own");
  }
  const { lease, compatibility, endpointIdentity, subscription } =
    await leaseApiModel(host, selection, "codex", context, lifetime);
  try {
    if (/^\s*-|[\0\r\n]/.test(lease.model))
      throw new Error("The selected endpoint returned an invalid model ID");
    const { projectId, sessionId } = context;
    const workspaceContext = host.services?.workspaceContext;
    const cwd = sessionId && workspaceContext
      ? (await new ConversationWorkspaceClient(workspaceContext).context({
          sessionId, ...(projectId ? { projectId } : {}),
        }, context)).path
      : undefined;
    if (isRemotePath(cwd)) throw new Error("Choose a local workspace for Codex Terminal.");
    const { home } = connections.apiHome("codex", executable, selection.profileId, endpointIdentity, lease.model, cwd);
    await mkdir(home, { recursive: true });
    lease.signal.throwIfAborted();
    context.signal.throwIfAborted();
    const native = connections.resolveAgentExecutable(executable);
    const env: Record<string, string | null> = { ...native.env };
    for (const key of [...inheritedCodexSessionKeys(), ...inheritedCodexAccountKeys()])
      env[key] = null;
    env.CODEX_HOME = home;
    env[codexModelTokenEnv] = lease.apiKey;
    const config: Record<string, string> = {};
    const effort = selection.reasoningEffort;
    if (effort !== "default" && (effort !== "max" || (subscription && !compatibility)))
      config.model_reasoning_effort = effort;
    if (selection.fastMode !== undefined)
      config.service_tier = selection.fastMode ? "priority" : "default";
    const provider = codexApiProviderConfig({
      baseUrl: lease.baseUrl,
      compatibility,
      subscription,
      ...(subscription && !compatibility && lease.nativeTools
        ? { nativeTools: lease.nativeTools }
        : {}),
    });
    const approval = await connections.terminalCodexApproval(context, target.approvalMode ?? "own");
    const windowsSandbox = await connections.prepareStandaloneCodexSandbox(executable, home, context, cwd);
    return {
      name: target.name,
      executable: native.executable,
      args: [
        ...native.args,
        ...codexTerminalArgs(applyCodexTerminalModel(target.args, { model: lease.model, config }, provider), approval, windowsSandbox),
      ],
      env,
      signal: lease.signal,
      release: () => lease.release(),
    };
  } catch (error) {
    await lease.release();
    throw error;
  }
}
