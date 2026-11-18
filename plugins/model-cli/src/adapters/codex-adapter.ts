import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentConnection,
  ConnectionInspection,
  StartRunInput,
} from "@yomni/contracts";
import { REASONING_EFFORTS } from "@yomni/model-catalog";
import { codexQuota } from "./codex-quota";
import { CodexRpc, type AgentRpc } from "./codex-rpc";
import { CodexRuntime } from "../protocols/codex-runtime";
import type { ConnectionAdapter, RuntimePorts } from "../adapter";
export class CodexAdapter implements ConnectionAdapter {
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
    },
  };
  private readonly logins = new Map<
    string,
    { rpc: AgentRpc; loginId: string; timer: ReturnType<typeof setTimeout> }
  >();
  constructor(
    private readonly root: string,
    private readonly openUrl: (url: string) => Promise<void>,
    private readonly transport = async (
      connection: AgentConnection,
      home?: string,
      cwd?: string,
    ): Promise<AgentRpc> => {
      const rpc = new CodexRpc(connection.executable, home, cwd);
      try {
        await rpc.initialize();
        return rpc;
      } catch (error) {
        rpc.close();
        throw error;
      }
    },
  ) {}
  private async connect(connection: AgentConnection, cwd?: string) {
    const home =
      !isRemotePath(cwd) && connection.authentication === "isolated-cli"
        ? join(this.root, "cli-homes", connection.id)
        : undefined;
    if (home) await mkdir(home, { recursive: true });
    return isRemotePath(cwd)
      ? this.transport(connection, home, cwd)
      : this.transport(connection, home);
  }
  async inspect(connection: AgentConnection): Promise<ConnectionInspection> {
    const rpc = await this.connect(connection);
    try {
      const account = await rpc.request("account/read", {
        refreshToken: false,
      });
      const models: ConnectionInspection["models"][number][] = [];
      let cursor: string | null = null;
      do {
        const page: { data: any[]; nextCursor?: string | null } =
          await rpc.request("model/list", {
            cursor,
            limit: 100,
            includeHidden: false,
          });
        for (const item of page.data ?? [])
          models.push({
            id: item.model,
            name: item.displayName,
            images: item.inputModalities?.includes("image") === true,
            supportsFastMode: Array.isArray(item.serviceTiers)
              ? item.serviceTiers.some(
                  (tier: { id: string }) => tier.id === "priority",
                )
              : item.additionalSpeedTiers?.includes("fast") === true,
            reasoningOptions: (item.supportedReasoningEfforts ?? []).map(
              (r: { reasoningEffort: string; description?: string }) => ({
                id: r.reasoningEffort,
                label: r.reasoningEffort,
              }),
            ),
            reasoningEfforts: (item.supportedReasoningEfforts ?? [])
              .map((r: { reasoningEffort: string }) => r.reasoningEffort)
              .filter((r: string) => REASONING_EFFORTS.includes(r as never)),
          });
        cursor = page.nextCursor ?? null;
      } while (cursor && models.length < 1000);
      // Older app-servers and API-key logins may have no subscription quota.
      const quota = account.account?.type?.toLowerCase().startsWith("chatgpt")
        ? await rpc
            .request<unknown>("account/rateLimits/read", {}, 3500)
            .then((raw) => codexQuota(raw))
            .catch(() => undefined)
        : undefined;
      const result: ConnectionInspection = {
        ...(quota ? { quota } : {}),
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
  async login(connection: AgentConnection) {
    const id = connection.id;
    if (connection.authentication !== "isolated-cli")
      throw new Error("Use codex login to manage the CLI-owned account");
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
      { ...ports, connect: (cwd?: string) => this.connect(connection, cwd) },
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
