import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { homedir } from "node:os";
import { codexSubscriptionAdapter, codexSubscriptionToken, hasCodexSubscription } from "./codex-subscription";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentConnection,
  ConnectionInspection,
  StartRunInput,
} from "@yomni/contracts";
import { REASONING_EFFORTS, codexAccountStatus } from "@yomni/model-catalog";
import type { ReasoningEffort } from "@yomni/contracts/model-profiles";
import { RpcRequestError } from "../transport/stdio-rpc";
import { CodexRpc, type AgentRpc } from "./codex-rpc";
import { CodexRuntime } from "../protocols/codex-runtime";
import { agentModelCatalogInputStamp } from "../transport/launch";
import type { ConnectionAdapter, RuntimePorts } from "../adapter";
import type { ApiCliRoute } from "../api-harness";
import { CodexResetCredits } from "./codex-reset-credits";
import { npmCliMaintenance } from "../npm-cli-maintenance";
import { codexAccountHome } from "./codex-launch-environment";

// The local account snapshot can outlive the ChatGPT login. A missing
// usage endpoint (e.g. an API-key account) is not evidence of sign-out.
function rejectedUsageLogin(type: unknown, error: unknown) {
  if (typeof type !== "string" || !/^chatgpt(?:AuthTokens)?$/i.test(type) || !(error instanceof Error))
    return false;
  if (error instanceof RpcRequestError && error.failureKind) return error.failureKind === "stale-token";
  return [
    /\btoken_(?:revoked|expired|invalidated)\b|invalidated oauth token/i,
    /refresh token (?:has expired|was revoked|was already used)/i,
    /(?:access token|authentication session) could not be refreshed/i,
    /backend-api\/wham\/usage failed: 401\b/i,
    /please (?:log out and )?sign in again|please reauthenticate|not logged in/i,
  ].some(pattern => pattern.test(error.message));
}

interface CodexModelListItem {
  model: string;
  displayName: string;
  inputModalities?: string[];
  serviceTiers?: { id: string }[];
  additionalSpeedTiers?: string[];
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
}

async function readModels(rpc: AgentRpc, configured?: string) {
  const models: ConnectionInspection["models"][number][] = [];
  const seen = new Set<string>();
  const pages = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: { data?: CodexModelListItem[]; nextCursor?: string | null } =
      await rpc.request("model/list", {
        cursor,
        limit: 100,
        includeHidden: false,
      });
    for (const item of page.data ?? []) {
      if (typeof item?.model !== "string" || !item.model.trim() || seen.has(item.model)) continue;
      seen.add(item.model);
      const reasoning = item.supportedReasoningEfforts ?? [];
      const initial = reasoning.some((entry) => entry.reasoningEffort === configured)
        ? configured
        : item.defaultReasoningEffort;
      models.push({
        id: item.model,
        name: item.displayName || item.model,
        images: item.inputModalities?.includes("image") === true,
        supportsFastMode:
          item.serviceTiers?.some((tier) => tier.id === "priority") === true ||
          item.additionalSpeedTiers?.includes("fast") === true,
        reasoningOptions: reasoning.map(({ reasoningEffort }) => ({
          id: reasoningEffort,
          label: reasoningEffort,
          ...(reasoningEffort === initial ? { isDefault: true } : {}),
        })),
        reasoningEfforts: reasoning
          .map(({ reasoningEffort }) => reasoningEffort)
          .filter((value): value is ReasoningEffort =>
            REASONING_EFFORTS.includes(value as never),
          ),
      });
    }
    cursor = typeof page.nextCursor === "string" && page.nextCursor.trim() ? page.nextCursor : null;
    if (!cursor || pages.has(cursor) || pages.size >= 100) break;
    pages.add(cursor);
  } while (cursor && models.length < 1000);
  return models;
}

export class CodexAdapter implements ConnectionAdapter {
  private readonly resetCredits: CodexResetCredits;
  readonly versionMaintenance = npmCliMaintenance({
    npmPackage: "@openai/codex",
    binName: "codex",
    releasesUrl: "https://github.com/openai/codex/releases",
  });
  readonly descriptor = {
    id: "codex",
    name: "Codex CLI",
    executable: "codex",
    providerId: "openai",
    protocol: "codex-app-server" as const,
    capabilities: {
      isolatedLogin: true,
      modelDiscovery: true,
      manualModels: false,
      resume: true,
      approvals: true,
      resetCredits: true,
      versionMaintenance: true,
    },
  };
  private readonly logins = new Map<
    string,
    { rpc: AgentRpc; loginId: string; timer: ReturnType<typeof setTimeout> }
  >();
  private harnessCatalog?: {
    stamp: string;
    expires: number;
    pending: boolean;
    refresh: boolean;
    models: Promise<ConnectionInspection["models"]>;
  };
  constructor(
    private readonly root: string,
    private readonly openUrl: (url: string) => Promise<void>,
    private readonly transport = async (
      connection: AgentConnection,
      home?: string,
      cwd?: string,
      route?: ApiCliRoute,
      hostTools?: RuntimePorts["hostTools"],
      sandbox?: { mode: Awaited<ReturnType<NonNullable<RuntimePorts["codexWindowsSandbox"]>>> },
    ): Promise<AgentRpc> => {
      const rpc = new CodexRpc(connection.executable, home, cwd, route, hostTools, sandbox?.mode, Boolean(sandbox));
      try {
        await rpc.initialize();
        if (isRemotePath(cwd)) {
          const account = await rpc.request("account/read", { refreshToken: false });
          if (!account.account && account.requiresOpenaiAuth)
            throw new Error("SSH_CODEX_LOGIN_REQUIRED");
        }
        return rpc;
      } catch (error) {
        rpc.close();
        throw error;
      }
    },
  ) {
    this.resetCredits = new CodexResetCredits(root);
  }
  private async connect(
    connection: AgentConnection,
    cwd?: string,
    route?: ApiCliRoute,
    hostTools?: RuntimePorts["hostTools"],
    sandbox?: { mode: Awaited<ReturnType<NonNullable<RuntimePorts["codexWindowsSandbox"]>>> },
  ) {
    if (isRemotePath(cwd)) return this.transport(connection, undefined, cwd);
    if (route) return this.transport(connection, route.home, cwd, route, hostTools, sandbox);
    const home = codexAccountHome(this.root, connection);
    if (home) await mkdir(home, { recursive: true });
    if (hostTools)
      return this.transport(connection, home, undefined, undefined, hostTools, sandbox);
    return sandbox ? this.transport(connection, home, cwd, undefined, undefined, sandbox) : this.transport(connection, home);
  }
  refreshHarnessModels() {
    // An explicit refresh may overlap a profile read. Share a success but
    // allow one fresh probe on the next read if that lookup was refused.
    if (this.harnessCatalog?.pending) this.harnessCatalog.refresh = true;
    else delete this.harnessCatalog;
  }
  harnessModels(executable: string): Promise<ConnectionInspection["models"]> {
    const stamp = agentModelCatalogInputStamp({ command: executable });
    const previous = this.harnessCatalog;
    if (previous?.stamp === stamp && previous.expires > Date.now()) {
      if (!previous.refresh) return previous.models;
      return previous.models.then(models => {
        if (models.length || agentModelCatalogInputStamp({ command: executable }) !== stamp) return models;
        return this.harnessModels(executable);
      });
    }
    const catalog = {
      stamp,
      pending: true,
      refresh: false,
      expires: Infinity,
      models: this.readHarnessModels(executable).catch(() => []).then(models => {
        const changed = agentModelCatalogInputStamp({ command: executable }) !== stamp;
        catalog.expires = changed || (!models.length && catalog.refresh)
          ? 0 : Date.now() + (models.length ? 5 * 60_000 : 15_000);
        catalog.pending = catalog.refresh = false;
        return changed ? [] : models;
      }),
    };
    this.harnessCatalog = catalog;
    return catalog.models;
  }
  private async readHarnessModels(executable: string): Promise<ConnectionInspection["models"]> {
    const home = join(this.root, "harness-catalog");
    await mkdir(home, { recursive: true });
    const rpc = new CodexRpc(executable, home);
    const deadline = setTimeout(() => rpc.close(), 3500);
    try {
      await rpc.initialize();
      return await readModels(rpc);
    } finally {
      clearTimeout(deadline);
      rpc.close();
      await rpc.waitForExit();
    }
  }
  private subscriptionHome(connection: AgentConnection) {
    return codexAccountHome(this.root, connection) ?? (process.env.CODEX_HOME || join(homedir(), ".codex"));
  }
  async inspect(connection: AgentConnection, workspace?: string): Promise<ConnectionInspection> {
    const rpc = await this.connect(connection, workspace);
    try {
      // These reads share one initialized RPC connection. Only the model
      // defaults need configuration, and quota errors need the account type
      // for classification, independent of the order in which replies arrive.
      const [account, models, usage] = await Promise.all([
        rpc.request("account/read", { refreshToken: false }),
        rpc.request<{ config?: { model_reasoning_effort?: string } }>(
          "config/read", { includeLayers: false }, 1500,
        ).catch(() => undefined)
          .then(settings => readModels(rpc, settings?.config?.model_reasoning_effort)),
        rpc.request("account/rateLimits/read", {}).then(
          quota => ({ quota, error: undefined }),
          (error: unknown) => ({ quota: undefined, error }),
        ),
      ]);
      const { quota } = usage;
      const signedOut = rejectedUsageLogin(account.account?.type, usage.error);
      if (signedOut) this.resetCredits.invalidate(connection.id);
      const status = codexAccountStatus(signedOut ? undefined : account, quota);
      const reset = signedOut || isRemotePath(workspace) ? undefined : await this.resetCredits.inspect(connection, account, quota);
      const result: ConnectionInspection = {
        status: reset?.summary ? { ...status, resetCredits: reset.summary } : status,
        ...(reset?.resetOffer ? { resetOffer: reset.resetOffer } : {}),
        connected: true,
        models,
        account: {
          state:
            !signedOut && (account.account || !account.requiresOpenaiAuth)
              ? "connected"
              : "sign-in-required",
          label: account.account?.email ?? account.account?.type ?? "Codex",
          subscription: !signedOut && !isRemotePath(workspace) && account.account?.type?.toLowerCase().startsWith("chatgpt") === true &&
            await hasCodexSubscription(this.subscriptionHome(connection)),
          managed: connection.authentication === "isolated-cli",
        },
      };
      return result;
    } finally {
      rpc.close();
    }
  }
  redeemResetCredit(connection: AgentConnection, token: string) {
    return this.resetCredits.redeem(connection, token, () => this.connect(connection));
  }
  invalidateAccount(id: string) {
    this.resetCredits.invalidate(id);
  }
  async login(connection: AgentConnection) {
    const id = connection.id;
    if (connection.authentication !== "isolated-cli")
      throw new Error("Use codex login to manage the CLI-owned account");
    this.invalidateAccount(id);
    await this.cancelLogin(id);
    const rpc = await this.connect(connection);
    try {
      const result = await rpc.request("account/login/start", {
        type: "chatgpt",
      });
      const url = new URL(result.authUrl);
      if (
        url.protocol !== "https:" ||
        !["auth.openai.com", "chatgpt.com"].includes(url.hostname)
      )
        throw new Error("Unexpected authentication URL");
      const timer = setTimeout(() => {
        void this.cancelLogin(id);
      }, 10 * 60_000);
      this.logins.set(id, { rpc, loginId: result.loginId, timer });
      rpc.subscribe((message) => {
        if (
          message.method === "account/login/completed" ||
          message.method === "connection/closed"
        ) {
          const pending = this.logins.get(id);
          if (pending?.rpc === rpc) {
            clearTimeout(pending.timer);
            this.logins.delete(id);
            rpc.close();
          }
        }
      });
      await this.openUrl(url.href);
    } catch (error) {
      const pending = this.logins.get(id);
      if (pending?.rpc === rpc) {
        clearTimeout(pending.timer);
        this.logins.delete(id);
      }
      rpc.close();
      throw error;
    }
  }
  async cancelLogin(id: string) {
    const pending = this.logins.get(id);
    if (!pending) return;
    this.logins.delete(id);
    clearTimeout(pending.timer);
    try {
      await pending.rpc.request("account/login/cancel", {
        loginId: pending.loginId,
      });
    } finally {
      pending.rpc.close();
    }
  }
  async logout(connection: AgentConnection) {
    const id = connection.id;
    if (connection.authentication !== "isolated-cli")
      throw new Error("CLI account is managed externally");
    this.invalidateAccount(id);
    await this.cancelLogin(id);
    const rpc = await this.connect(connection);
    try {
      await rpc.request("account/logout");
    } finally {
      rpc.close();
    }
  }
  private readonly refreshes = new Map<string, Promise<void>>();
  async subscription(
    connection: AgentConnection,
    model: string,
    reasoning: import("@yomni/contracts").ReasoningEffort,
  ) {
    const info = await this.inspect(connection);
    if (!info.account.subscription || info.account.state !== "connected")
      throw new Error(
        "Sign in with a ChatGPT subscription and refresh the model source.",
      );
    const metadata = info.models.find((item) => item.id === model);
    if (!metadata)
      throw new Error(
        "This model is no longer available. Refresh the model source.",
      );
    const home = this.subscriptionHome(connection);
    return codexSubscriptionAdapter(metadata, reasoning, () =>
      codexSubscriptionToken(home, async () => {
        let pending = this.refreshes.get(home);
        if (!pending) {
          pending = (async () => {
            const rpc = await this.connect(connection);
            try {
              await rpc.request("account/read", { refreshToken: true });
            } finally {
              rpc.close();
            }
          })();
          this.refreshes.set(home, pending);
        }
        try {
          await pending;
        } finally {
          if (this.refreshes.get(home) === pending) this.refreshes.delete(home);
        }
      }),
    );
  }
  runtime(
    connection: AgentConnection,
    input: StartRunInput,
    ports: RuntimePorts,
  ) {
    const isolatedHome = codexAccountHome(this.root, connection);
    return new CodexRuntime(
      {
        ...ports,
        ...(isolatedHome && { isolatedHome }),
        connect: async (cwd?: string, request?: import("@yomni/contracts").ModelRequest) => {
          if (!request || !ports.prepareCodexSandbox || isRemotePath(cwd))
            return this.connect(connection, cwd, ports.apiRoute, ports.hostTools);
          const mode = await ports.codexWindowsSandbox?.();
          const connect = () => this.connect(connection, cwd, ports.apiRoute, ports.hostTools, { mode });
          let rpc = await connect();
          try {
            const home = ports.apiRoute?.home ?? codexAccountHome(this.root, connection);
            await ports.prepareCodexSandbox(home, mode, request, async (action, reload) => {
              if (reload) {
                rpc.close();
                await rpc.waitForExit?.();
                request.signal.throwIfAborted();
                rpc = await connect();
              }
              await action(rpc);
            });
            return rpc;
          } catch (error) {
            rpc.close();
            throw error;
          }
        },
      },
      input.selection,
      input.executionMode,
    );
  }
  close() {
    for (const pending of this.logins.values()) {
      clearTimeout(pending.timer);
      pending.rpc.close();
    }
    this.logins.clear();
  }
}
