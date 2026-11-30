import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentConnection,
  ConnectionInspection,
  StartRunInput,
} from "@yomni/contracts";
import { REASONING_EFFORTS, codexAccountStatus } from "@yomni/model-catalog";
import type { ReasoningEffort } from "@yomni/contracts/model-profiles";
import { CodexRpc, type AgentRpc } from "./codex-rpc";
import { CodexRuntime } from "../protocols/codex-runtime";
import type { ConnectionAdapter, RuntimePorts } from "../adapter";
import type { ApiCliRoute } from "../api-harness";
import { CodexResetCredits } from "./codex-reset-credits";
import { npmCliMaintenance } from "../npm-cli-maintenance";

interface CodexModelListItem {
  model: string;
  displayName: string;
  inputModalities?: string[];
  serviceTiers?: { id: string }[];
  additionalSpeedTiers?: string[];
  supportedReasoningEfforts?: { reasoningEffort: string }[];
}

async function readModels(rpc: AgentRpc) {
  const models: ConnectionInspection["models"][number][] = [];
  let cursor: string | null = null;
  do {
    const page: { data?: CodexModelListItem[]; nextCursor?: string | null } =
      await rpc.request("model/list", {
        cursor,
        limit: 100,
        includeHidden: false,
      });
    for (const item of page.data ?? []) {
      const reasoning = item.supportedReasoningEfforts ?? [];
      models.push({
        id: item.model,
        name: item.displayName,
        images: item.inputModalities?.includes("image") === true,
        supportsFastMode:
          item.serviceTiers?.some((tier) => tier.id === "priority") === true ||
          item.additionalSpeedTiers?.includes("fast") === true,
        reasoningOptions: reasoning.map(({ reasoningEffort }) => ({
          id: reasoningEffort,
          label: reasoningEffort,
        })),
        reasoningEfforts: reasoning
          .map(({ reasoningEffort }) => reasoningEffort)
          .filter((value): value is ReasoningEffort =>
            REASONING_EFFORTS.includes(value as never),
          ),
      });
    }
    cursor = page.nextCursor ?? null;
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
  private fastCatalog?: {
    executable: string;
    expires: number;
    models: Promise<readonly string[]>;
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
    ): Promise<AgentRpc> => {
      const rpc = new CodexRpc(connection.executable, home, cwd, route, hostTools);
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
  ) {
    if (isRemotePath(cwd)) return this.transport(connection, undefined, cwd);
    if (route) return this.transport(connection, route.home, cwd, route, hostTools);
    const home =
      connection.authentication === "isolated-cli"
        ? join(this.root, "cli-homes", connection.id)
        : undefined;
    if (home) await mkdir(home, { recursive: true });
    if (hostTools)
      return this.transport(connection, home, undefined, undefined, hostTools);
    return this.transport(connection, home);
  }
  fastModels(executable: string): Promise<readonly string[]> {
    const previous = this.fastCatalog;
    if (previous?.executable === executable && previous.expires > Date.now())
      return previous.models;
    const catalog = {
      executable,
      expires: Date.now() + 5 * 60_000,
      models: this.readFastModels(executable).catch(() => {
        catalog.expires = Date.now() + 15_000;
        return [];
      }),
    };
    this.fastCatalog = catalog;
    return catalog.models;
  }
  private async readFastModels(executable: string): Promise<readonly string[]> {
    const home = join(this.root, "harness-catalog");
    await mkdir(home, { recursive: true });
    const rpc = new CodexRpc(executable, home);
    const deadline = setTimeout(() => rpc.close(), 3500);
    try {
      await rpc.initialize();
      return (await readModels(rpc))
        .filter((model) => model.supportsFastMode)
        .map((model) => model.id);
    } finally {
      clearTimeout(deadline);
      rpc.close();
      await rpc.waitForExit();
    }
  }
  async inspect(connection: AgentConnection, workspace?: string): Promise<ConnectionInspection> {
    const rpc = await this.connect(connection, workspace);
    try {
      const account = await rpc.request("account/read", {
        refreshToken: false,
      });
      const models = await readModels(rpc);
      const quota = await rpc.request("account/rateLimits/read", {}).catch(() => undefined);
      const status = codexAccountStatus(account, quota);
      const reset = isRemotePath(workspace) ? undefined : await this.resetCredits.inspect(connection, account, quota);
      const result: ConnectionInspection = {
        status: reset?.summary ? { ...status, resetCredits: reset.summary } : status,
        ...(reset?.resetOffer ? { resetOffer: reset.resetOffer } : {}),
        connected: true,
        models,
        account: {
          state:
            account.account || !account.requiresOpenaiAuth
              ? "connected"
              : "sign-in-required",
          label: account.account?.email ?? account.account?.type ?? "Codex",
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
  runtime(
    connection: AgentConnection,
    input: StartRunInput,
    ports: RuntimePorts,
  ) {
    return new CodexRuntime(
      {
        ...ports,
        connect: (cwd?: string) =>
          this.connect(connection, cwd, ports.apiRoute, ports.hostTools),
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
