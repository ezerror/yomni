import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type {
  Client,
  ClientChannel,
  ConnectConfig,
  ExecOptions,
} from "ssh2";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { SshProfile, SshProfileInput } from "@yomni/contracts/ssh";
import type {
  RemoteWorkspaceTransport,
  WorkspacePty,
} from "@yomni/plugin-sdk/workspace-transport";
import { assertOptionalRemoteConnection } from "@yomni/plugin-sdk/workspace-transport";
import { remotePath } from "@yomni/plugin-sdk/workspace-path";
import { readJson, writeJson } from "./atomic-json";
import { RemoteFiles } from "./remote-files";
import { BrowserLoopbackForwards } from "./browser-loopback-forwards";

import {
  openChannel,
  SshOperationError,
  terminateChannel,
} from "./ssh-operation";

interface StoredProfile extends Omit<SshProfileInput, "secret" | "saveSecret"> {
  id: string;
  encryptedSecret?: string;
}
interface Catalog {
  profiles: StoredProfile[];
  hostKeys: Record<string, string>;
}
interface Connection {
  client: Client;
  identity?: object;
  jump?: Client;
  files?: Promise<RemoteFiles>;
  channels: Set<ClientChannel>;
  browserForwards?: BrowserLoopbackForwards;
}
export const shellQuote = (value: string): string =>
  "'" + value.replaceAll("'", "'\\''") + "'";
const expandHome = (path: string): string =>
  path.startsWith("~/") || path.startsWith("~\\")
    ? join(homedir(), path.slice(2))
    : path;
let sshClient: typeof Client | undefined;

export class SshService implements RemoteWorkspaceTransport {
  private readonly listeners = new Set<() => void>();
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed() {
    for (const listener of this.listeners) listener();
  }
  private catalog: Catalog = { profiles: [], hostKeys: {} };
  private connections = new Map<string, Connection>();
  private connecting = new Map<string, Promise<Connection>>();
  private attempts = new Map<string, AbortController>();
  private suspended = new Set<string>();
  private maintained = new Set<string>();
  private retries = new Map<string, number>();
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private secrets = new Map<string, string>();
  private errors = new Map<string, string>();
  private authenticationRequired = new Set<string>();
  private queue = Promise.resolve();
  private disposed = false;
  constructor(
    private filePath: string,
    private codec: {
      encrypt(value: string): string | Promise<string>;
      decrypt(value: string): string | Promise<string>;
    },
    private trustHost: (
      host: string,
      fingerprint: string,
      previous?: string,
    ) => Promise<boolean>,
  ) {}
  async initialize() {
    this.catalog = await readJson(this.filePath, this.catalog);
  }
  connected(profileId: string): boolean {
    return this.connections.has(profileId);
  }
  list(): SshProfile[] {
    return this.catalog.profiles.map(({ encryptedSecret, ...profile }) => ({
      ...profile,
      hasSavedSecret: !!encryptedSecret,
      status: this.reconnectTimers.has(profile.id)
        ? "reconnecting"
        : this.connecting.has(profile.id)
          ? "connecting"
          : this.connections.has(profile.id)
            ? "connected"
            : this.errors.has(profile.id)
              ? "error"
              : "disconnected",
      ...(this.errors.has(profile.id)
        ? { error: this.errors.get(profile.id)! }
        : {}),
    }));
  }
  private profile(id: string) {
    const profile = this.catalog.profiles.find((item) => item.id === id);
    if (!profile) throw new Error("SSH connection does not exist");
    return profile;
  }
  private mutate(change: (catalog: Catalog) => void): Promise<void> {
    const operation = this.queue.then(async () => {
      const next = structuredClone(this.catalog);
      change(next);
      await writeJson(this.filePath, next);
      this.catalog = next;
      this.changed();
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async save(
    input: SshProfileInput,
    id: string = randomUUID(),
  ): Promise<SshProfile> {
    if (this.connecting.has(id))
      throw new Error("Wait for the SSH connection attempt to finish");
    if (input.jumpProfileId) {
      if (input.jumpHost?.trim())
        throw new Error("请选择已保存的跳板连接或 SSH 配置别名，不能同时设置");
      const jump = this.profile(input.jumpProfileId);
      if (jump.id === id || jump.jumpProfileId || jump.jumpHost)
        throw new Error("只支持单级跳板连接，不能循环或嵌套");
    }
    if (
      (input.jumpProfileId || input.jumpHost) &&
      this.catalog.profiles.some((item) => item.jumpProfileId === id)
    )
      throw new Error("此连接正在作为跳板使用，不能再设置上一级跳板");
    const { secret, saveSecret, ...values } = input;
    const previous = this.catalog.profiles.find((item) => item.id === id);
    const sameIdentity =
      previous &&
      previous.host === input.host &&
      previous.port === input.port &&
      previous.username === input.username &&
      previous.authMethod === input.authMethod &&
      previous.privateKeyPath === input.privateKeyPath;
    const encryptedSecret =
      saveSecret && secret
        ? await this.codec.encrypt(secret)
        : saveSecret !== false && !secret && sameIdentity
          ? previous.encryptedSecret
          : undefined;
    const profile: StoredProfile = {
      ...values,
      id,
      ...(encryptedSecret ? { encryptedSecret } : {}),
    };
    await this.mutate((catalog) => {
      const index = catalog.profiles.findIndex((item) => item.id === id);
      if (index >= 0) catalog.profiles[index] = profile;
      else catalog.profiles.push(profile);
    });
    this.disconnect(id);
    this.suspended.delete(id);
    this.authenticationRequired.delete(id);
    if (secret) this.secrets.set(id, secret);
    else if (!sameIdentity) this.secrets.delete(id);
    return this.list().find((item) => item.id === id)!;
  }
  async remove(id: string) {
    if (this.catalog.profiles.some((item) => item.jumpProfileId === id))
      throw new Error("此连接正在被其他 SSH 连接用作跳板，请先解除引用");
    if (this.connecting.has(id))
      throw new Error("Wait for the SSH connection attempt to finish");
    await this.mutate((catalog) => {
      catalog.profiles = catalog.profiles.filter((item) => item.id !== id);
    });
    this.disconnect(id);
    this.secrets.delete(id);
    this.authenticationRequired.delete(id);
  }
  disconnect(id: string) {
    this.suspended.add(id);
    this.attempts.get(id)?.abort();
    this.maintained.delete(id);
    clearTimeout(this.reconnectTimers.get(id));
    this.reconnectTimers.delete(id);
    this.retries.delete(id);
    const connection = this.connections.get(id);
    if (connection) {
      this.connections.delete(id);
      connection.browserForwards?.close();
      for (const channel of connection.channels) terminateChannel(channel);
      connection.client.end();
      connection.jump?.end();
    }
    this.errors.delete(id);
    this.changed();
  }
  async importConfig(alias: string): Promise<SshProfileInput> {
    if (!/^[a-zA-Z0-9_.@:[\]-]+$/.test(alias) || alias.startsWith("-"))
      throw new Error("Invalid SSH config alias");
    const endpoint = alias.match(/^(?:([^@]+)@)?(\[[^\]]+\]|[^:@]+):(\d+)$/);
    const target = endpoint
      ? (endpoint[1] ? endpoint[1] + "@" : "") + endpoint[2]
      : alias;
    const { stdout } = await promisify(execFile)(
      "ssh",
      ["-G", ...(endpoint ? ["-p", endpoint[3]!] : []), target],
      { timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
    const fields = new Map<string, string>();
    const identities: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const space = line.indexOf(" ");
      if (line.startsWith("identityfile "))
        identities.push(line.slice(space + 1).trim());
      if (space > 0 && !fields.has(line.slice(0, space)))
        fields.set(line.slice(0, space), line.slice(space + 1));
    }
    let key: string | undefined;
    for (const identity of identities) {
      if (identity === "none") continue;
      const path = expandHome(
        identity
          .replace(/^"(.*)"$/, "$1")
          .replaceAll("%d", homedir())
          .replaceAll("%h", fields.get("hostname") ?? target)
          .replaceAll("%r", fields.get("user") ?? ""),
      );
      if (
        await readFile(path).then(
          () => true,
          () => false,
        )
      ) {
        key = path;
        break;
      }
    }
    const proxyCommand = fields.get("proxycommand");
    if (proxyCommand && proxyCommand !== "none")
      throw new Error(
        "此 SSH 配置使用 ProxyCommand，请改用单级 ProxyJump；不能忽略代理后直连目标",
      );
    const jumpHost = fields.get("proxyjump");
    return {
      name: alias,
      host: (fields.get("hostname") ?? alias).replace(/^\[|\]$/g, ""),
      port: Number(fields.get("port") ?? 22),
      username: fields.get("user") ?? "",
      authMethod: key ? "privateKey" : "agent",
      ...(key ? { privateKeyPath: key } : {}),
      ...(jumpHost && jumpHost !== "none" ? { jumpHost } : {}),
    };
  }
  async connect(id: string, secret?: string): Promise<void> {
    if (this.attempts.get(id)?.signal.aborted)
      await this.connecting.get(id)?.catch(() => {});
    if (secret !== undefined) {
      await this.connecting.get(id)?.catch(() => {});
      this.secrets.set(id, secret);
    }
    // An explicit user reconnect can retry; background reads cannot keep
    // submitting rejected credentials and lock the account.
    this.authenticationRequired.delete(id);
    this.suspended.delete(id);
    clearTimeout(this.reconnectTimers.get(id));
    this.reconnectTimers.delete(id);
    this.retries.delete(id);
    await this.connection(id);
  }
  private scheduleReconnect(id: string) {
    if (
      this.disposed ||
      this.suspended.has(id) ||
      this.authenticationRequired.has(id) ||
      !this.maintained.has(id) ||
      this.reconnectTimers.has(id)
    )
      return;
    const attempt = this.retries.get(id) ?? 0;
    const delays = [1000, 2000, 4000, 8000, 15000, 30000];
    this.retries.set(id, attempt + 1);
    const timer = setTimeout(
      () => {
        this.reconnectTimers.delete(id);
        void this.connection(id).catch(() => {});
      },
      delays[Math.min(attempt, delays.length - 1)]! *
        (0.8 + Math.random() * 0.4),
    );
    timer.unref();
    this.reconnectTimers.set(id, timer);
    this.changed();
  }
  private async connection(id: string): Promise<Connection> {
    if (this.disposed) throw new Error("SSH service closed");
    if (this.suspended.has(id))
      throw new SshOperationError(
        "SSH_DISCONNECTED",
        "连接已手动断开，请在 SSH 远程连接中重新连接",
      );
    const existing = this.connections.get(id);
    if (existing) return existing;
    const pending = this.connecting.get(id);
    if (pending) return pending;
    if (this.reconnectTimers.has(id))
      throw new SshOperationError(
        "SSH_RECONNECTING",
        "连接已断开，正在等待重连；本次操作不会自动重放",
      );
    if (this.authenticationRequired.has(id))
      throw Object.assign(
        new Error(
          this.errors.get(id) ??
            "SSH_AUTH_REQUIRED：请打开 SSH 远程连接，重新输入密码或私钥口令后连接",
        ),
        { code: "SSH_AUTH_REQUIRED" },
      );
    const controller = new AbortController();
    clearTimeout(this.reconnectTimers.get(id));
    this.reconnectTimers.delete(id);
    this.attempts.set(id, controller);
    const operation = this.open(this.profile(id), controller.signal);
    this.connecting.set(id, operation);
    this.changed();
    try {
      const connection = await operation;
      if (this.disposed || controller.signal.aborted) {
        connection.client.end();
        connection.jump?.end();
        throw new Error("SSH service closed");
      }
      this.connections.set(id, connection);
      this.maintained.add(id);
      this.retries.delete(id);
      this.errors.delete(id);
      connection.client.once("close", () => {
        connection.browserForwards?.close();
        if (this.connections.get(id) === connection) {
          this.connections.delete(id);
          this.errors.set(id, "连接已断开，可重新连接");
          this.scheduleReconnect(id);
        }
        connection.jump?.end();
      });
      return connection;
    } catch (error) {
      const authentication =
        (error as { level?: string; code?: string })?.level ===
          "client-authentication" ||
        (error as { code?: string })?.code === "SSH_AUTH_REQUIRED";
      if (authentication) {
        const message =
          (error as { code?: string })?.code === "SSH_AUTH_REQUIRED"
            ? (error as Error).message
            : "SSH_AUTH_REQUIRED：服务器拒绝了认证。请打开「添加项目 → SSH 远程连接」，检查用户名并重新输入密码或私钥口令后点击连接；需要重启后自动恢复时勾选加密保存凭据。";
        this.authenticationRequired.add(id);
        this.errors.set(id, message);
        this.secrets.delete(id);
        throw Object.assign(new Error(message, { cause: error }), {
          code: "SSH_AUTH_REQUIRED",
        });
      }
      if (!controller.signal.aborted)
        this.errors.set(
          id,
          error instanceof Error ? error.message : String(error),
        );
      if (
        String((error as { code?: string })?.code).startsWith("SSH_HOST_KEY_")
      )
        this.suspended.add(id);
      this.scheduleReconnect(id);
      throw error;
    } finally {
      this.connecting.delete(id);
      this.attempts.delete(id);
      this.changed();
    }
  }
  private async options(profile: SshProfileInput): Promise<ConnectConfig> {
    const secret = profile.secret;
    return {
      host: profile.host,
      port: profile.port,
      username: profile.username,
      readyTimeout: 20000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      agentForward: profile.forwardAgent === true,
      ...(profile.authMethod === "password"
        ? { password: secret ?? "" }
        : profile.authMethod === "privateKey"
          ? {
              privateKey: await readFile(
                expandHome(profile.privateKeyPath ?? ""),
              ),
              ...(secret ? { passphrase: secret } : {}),
            }
          : {}),
      ...(profile.authMethod === "agent" || profile.forwardAgent
        ? {
            agent:
              process.env.SSH_AUTH_SOCK ??
              (process.platform === "win32"
                ? "\\\\.\\pipe\\openssh-ssh-agent"
                : ""),
          }
        : {}),
    };
  }
  private async verified(
    profile: SshProfileInput,
    sock?: ConnectConfig["sock"],
    signal?: AbortSignal,
  ): Promise<Client> {
    const base = await this.options(profile);
    const SshClient = (sshClient ??= (await import("ssh2")).default.Client);
    signal?.throwIfAborted();
    const address = `[${profile.host}]:${profile.port}`;
    let candidate: string | undefined;
    let closed = false;
    const pinned = this.catalog.hostKeys[address];
    const client = await new Promise<Client>((resolve, reject) => {
      const client = new SshClient();
      client.once("close", () => {
        closed = true;
      });
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        client.end();
        reject(error);
      };
      const aborted = () =>
        fail(
          new SshOperationError("SSH_OPERATION_CANCELLED", "SSH 连接已取消"),
        );
      const timer = setTimeout(
        () =>
          fail(new SshOperationError("SSH_CONNECT_TIMED_OUT", "SSH 连接超时")),
        30_000,
      );
      client.once("ready", () => {
        if (settled) {
          client.end();
          return;
        }
        settled = true;
        cleanup();
        resolve(client);
      });
      client.once("close", () =>
        fail(
          new SshOperationError(
            "SSH_CONNECTION_CLOSED",
            "SSH 连接在认证完成前关闭",
          ),
        ),
      );
      client.on("error", (error) => {
        if (settled) client.end();
        else fail(error);
      });
      if (signal?.aborted) {
        aborted();
        return;
      }
      signal?.addEventListener("abort", aborted, { once: true });
      try {
        client.connect({
          ...base,
          ...(sock ? { sock } : {}),
          hostVerifier: (key: Buffer, verify: (accepted: boolean) => void) => {
            candidate =
              "SHA256:" +
              createHash("sha256")
                .update(key)
                .digest("base64")
                .replace(/=+$/, "");
            if (
              candidate === this.catalog.hostKeys[address] ||
              candidate === pinned
            ) {
              verify(true);
              return;
            }
            void this.trustHost(address, candidate, pinned)
              .then((accepted) => {
                if (settled) {
                  verify(false);
                  return;
                }
                if (!accepted)
                  fail(
                    new SshOperationError(
                      pinned ? "SSH_HOST_KEY_CHANGED" : "SSH_HOST_KEY_REJECTED",
                      pinned
                        ? "服务器主机密钥已变化，连接已停止"
                        : "未信任服务器主机密钥",
                    ),
                  );
                verify(accepted);
              })
              .catch(() => {
                verify(false);
                fail(
                  new SshOperationError(
                    "SSH_HOST_KEY_REJECTED",
                    "无法确认服务器主机密钥",
                  ),
                );
              });
          },
        });
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    if (candidate && candidate !== pinned)
      await this.mutate((catalog) => {
        catalog.hostKeys[address] = candidate!;
      }).catch((error) => {
        client.end();
        throw error;
      });
    if (closed || signal?.aborted) {
      client.end();
      throw new SshOperationError(
        "SSH_CONNECTION_CLOSED",
        "SSH 连接在初始化期间关闭",
      );
    }
    return client;
  }
  private async credentials(profile: StoredProfile): Promise<SshProfileInput> {
    let secret = this.secrets.get(profile.id);
    if (secret === undefined && profile.encryptedSecret) {
      try {
        secret = await this.codec.decrypt(profile.encryptedSecret);
      } catch (cause) {
        throw Object.assign(
          new Error(
            "SSH_AUTH_REQUIRED：无法解密已保存的凭据，请在 SSH 远程连接中重新输入并保存",
            { cause },
          ),
          { code: "SSH_AUTH_REQUIRED" },
        );
      }
    }
    if (profile.authMethod === "password" && !secret)
      throw Object.assign(
        new Error(
          "SSH_AUTH_REQUIRED：此连接没有可用密码。重启后未保存的密码需要重新输入；请打开「设置 → 远程连接」，编辑连接并输入密码后保存，再点击连接。勾选加密保存可在下次启动时恢复。",
        ),
        { code: "SSH_AUTH_REQUIRED" },
      );
    return { ...profile, ...(secret !== undefined ? { secret } : {}) };
  }
  private async open(
    profile: StoredProfile,
    signal: AbortSignal,
  ): Promise<Connection> {
    const authenticated = await this.credentials(profile);
    let jump: Client | undefined;
    try {
      if (!profile.jumpHost && !profile.jumpProfileId)
        return {
          client: await this.verified(authenticated, undefined, signal),
          channels: new Set(),
        };
      if (profile.jumpHost?.includes(","))
        throw new Error("Only one jump host is supported");
      const jumpProfile = profile.jumpProfileId
        ? await this.credentials(this.profile(profile.jumpProfileId))
        : await this.importConfig(profile.jumpHost!);
      if (jumpProfile.jumpHost || jumpProfile.jumpProfileId)
        throw new Error("Nested jump hosts are unsupported");
      jump = await this.verified(jumpProfile, undefined, signal);
      const sock = await openChannel(
        jump,
        (done) =>
          jump!.forwardOut("127.0.0.1", 0, profile.host, profile.port, done),
        signal,
      );
      return {
        client: await this.verified(authenticated, sock, signal),
        jump,
        channels: new Set(),
      };
    } catch (error) {
      jump?.end();
      throw error;
    }
  }
  private async channel(
    id: string,
    command: string,
    options: ExecOptions = {},
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    assertOptionalRemoteConnection(this.connected(id));
    const connection = await this.connection(id);
    signal?.throwIfAborted();
    const execOptions = {
      ...options,
      agentForward: this.profile(id).forwardAgent === true,
    };
    const channel = await openChannel(
      connection.client,
      (done) => connection.client.exec(command, execOptions, done),
      signal,
    );
    if (signal?.aborted || this.connections.get(id) !== connection) {
      terminateChannel(channel);
      throw new SshOperationError(
        "SSH_OPERATION_CANCELLED",
        "SSH 连接已改变，远程操作已取消",
        "possible",
      );
    }
    connection.channels.add(channel);
    channel.once("close", () => connection.channels.delete(channel));
    return { channel, connection };
  }
  private async files(id: string): Promise<RemoteFiles> {
    assertOptionalRemoteConnection(this.connected(id));
    const connection = await this.connection(id);
    if (!connection.files) {
      connection.files = new Promise<RemoteFiles>((resolve, reject) => {
        let settled = false;
        let session: import("ssh2").SFTPWrapper | undefined;
        const cleanup = () => {
          clearTimeout(timer);
          connection.client.removeListener("close", disconnected);
          session?.removeListener("error", failed);
          session?.removeListener("close", disconnected);
        };
        const failed = (error: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          session?.end();
          reject(error);
        };
        const disconnected = () =>
          failed(new Error("SSH connection closed during SFTP initialization"));
        const timer = setTimeout(
          () => failed(new Error("SFTP initialization timed out")),
          15000,
        );
        connection.client.once("close", disconnected);
        connection.client.sftp((error, sftp) => {
          if (settled) {
            sftp?.end();
            return;
          }
          if (error) {
            failed(error);
            return;
          }
          session = sftp;
          sftp.once("error", failed);
          sftp.once("close", disconnected);
          sftp.realpath(".", (error, home) => {
            if (settled) {
              sftp.end();
              return;
            }
            if (error || this.connections.get(id) !== connection) {
              failed(error ?? new Error("SSH connection changed"));
              return;
            }
            settled = true;
            cleanup();
            const disconnected = () => files.close();
            const files = new RemoteFiles(sftp, id, home, () => {
              connection.client.removeListener("close", disconnected);
              delete connection.files;
            });
            connection.client.once("close", disconnected);
            resolve(files);
          });
        });
      }).catch((error) => {
        delete connection.files;
        throw error;
      });
    }
    return connection.files;
  }
  private async identity(id: string, path: string, follow: boolean) {
    // Metadata comes from the named path, never from an SFTP handle.
    const flags = follow ? "-L " : "";
    const command = `stat ${flags}-c '%d|%i|%h|%s|%Y|%Z|%y|%z' -- ${shellQuote(path)} 2>/dev/null || stat ${flags}-f '%d|%i|%l|%z|%m|%c|%m|%c' ${shellQuote(path)} 2>/dev/null`;
    const { channel } = await this.channel(id, command);
    return new Promise<Record<string, number>>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => {
        channel.close();
        reject(new Error("SSH metadata query timed out"));
      }, 10000);
      channel.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        if (output.length > 4096) {
          channel.close();
          reject(new Error("Invalid SSH file metadata"));
        }
      });
      channel.once("error", reject);
      channel.once("close", (code: number) => {
        clearTimeout(timer);
        const fields = output.trim().split("|");
        const values = fields.slice(0, 6).map(Number);
        if (
          code !== 0 ||
          fields.length !== 8 ||
          values.some((value) => !Number.isSafeInteger(value))
        ) {
          reject(
            Object.assign(
              new Error("服务器未提供可靠的 POSIX stat 文件身份能力"),
              { code: "ENOTSUP" },
            ),
          );
          return;
        }
        const [dev, ino, nlink, size, mtime, ctime] = values as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        const identity = {
          dev,
          ino,
          nlink,
          size,
          mtimeMs: /^-?\d+$/.test(fields[6]!)
            ? mtime * 1000
            : Date.parse(fields[6]!),
          ctimeMs: /^-?\d+$/.test(fields[7]!)
            ? ctime * 1000
            : Date.parse(fields[7]!),
        };
        if (Object.values(identity).some((value) => !Number.isFinite(value))) {
          reject(
            Object.assign(new Error("Invalid SSH file identity timestamps"), {
              code: "ENOTSUP",
            }),
          );
          return;
        }
        resolve(identity);
      });
    });
  }
  async file(
    operation: string,
    args: unknown[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    const uri = args.find(
      (arg) => typeof arg === "string" && arg.startsWith("ssh://"),
    );
    if (typeof uri !== "string") throw new Error("Remote file path required");
    const target = remotePath(uri);
    const files = await this.files(target.profileId);
    signal?.throwIfAborted();
    const result = await files.file(
      operation === "statIdentity" ? "stat" : operation,
      args,
    );
    if (operation === "statIdentity") {
      // SFTP attributes remain usable when a server lacks POSIX commands.
      const path = await files.path(uri);
      try {
        const identity = await this.identity(target.profileId, path, true);
        const attributes = result as { size: number; mtimeMs: number };
        if (
          attributes.size === identity.size &&
          Math.floor(attributes.mtimeMs / 1000) ===
            Math.floor(identity.mtimeMs! / 1000)
        )
          Object.assign(result as object, identity);
      } catch {
        /* Missing identity is explicit; transactional callers reject it. */
      }
    }
    return result;
  }
  spawn(
    executable: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess {
    const cwd = remotePath(String(options.cwd));
    const emitter = new EventEmitter() as ChildProcess;
    const stdin = new PassThrough(),
      stdout = new PassThrough(),
      stderr = new PassThrough();
    Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: undefined,
      exitCode: null,
      signalCode: null,
      killed: false,
      yomniRemote: true,
    });
    let channel: ClientChannel | undefined,
      stopped = false,
      finished = false;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number | null, signal: string | null = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
      Object.assign(emitter, { exitCode: code, signalCode: signal });
      stdout.end();
      stderr.end();
      stdin.destroy();
      emitter.emit("exit", code, signal);
      emitter.emit("close", code, signal);
    };
    const cancel = () => {
      emitter.kill();
    };
    emitter.kill = (signal = "SIGTERM") => {
      if (finished) return false;
      stopped = true;
      Object.assign(emitter, { killed: true });
      controller.abort();
      const name =
        typeof signal === "string" ? signal.replace(/^SIG/, "") : "TERM";
      terminateChannel(channel, name);
      finish(null, `SIG${name}`);
      return true;
    };
    // Only operation-specific environment is sent. Local tokens and application flags stay local.
    const env = Object.entries(options.env ?? {})
      .filter(
        ([name, value]) =>
          /^(GIT_TERMINAL_PROMPT|GIT_OPTIONAL_LOCKS|RIPGREP_CONFIG_PATH|TERM|COLORTERM)$/.test(
            name,
          ) && typeof value === "string",
      )
      .map(([name, value]) => `${name}=${shellQuote(value!)}`);
    const directory =
      cwd.path === "/~"
        ? '"$HOME"'
        : cwd.path.startsWith("/~/")
          ? '"$HOME"/' + shellQuote(cwd.path.slice(3))
          : shellQuote(cwd.path);
    const command = `cd -- ${directory} && exec ${env.length ? "env " + env.join(" ") + " " : ""}${shellQuote(executable)} ${args.map(shellQuote).join(" ")}`;
    options.signal?.addEventListener("abort", cancel, { once: true });
    // Defer completion until consumers have attached their event listeners.
    if (options.signal?.aborted) {
      queueMicrotask(cancel);
      return emitter;
    }
    if (options.timeout && options.timeout > 0)
      timer = setTimeout(cancel, options.timeout);
    void this.channel(cwd.profileId, command, {}, controller.signal)
      .then(({ channel: stream }) => {
        channel = stream;
        if (stopped || options.signal?.aborted) {
          stream.close();
          if (!finished) finish(null, "SIGTERM");
          return;
        }
        stream.once("exit", (code: number | null, signal: string | null) => {
          Object.assign(emitter, { exitCode: code, signalCode: signal });
        });
        stream.once("close", (code: number | null, signal?: string) =>
          finish(
            code ?? emitter.exitCode,
            signal ?? emitter.signalCode ?? null,
          ),
        );
        stream.once("error", (error: Error) => {
          emitter.emit("error", error);
          finish(null);
        });
        stream.pipe(stdout);
        stream.stderr.pipe(stderr);
        if (
          options.stdio === "ignore" ||
          (Array.isArray(options.stdio) && options.stdio[0] === "ignore")
        )
          stream.end();
        else stdin.pipe(stream);
        emitter.emit("spawn");
      })
      .catch((error) => {
        if (!finished) {
          emitter.emit("error", error);
          finish(null);
        }
      });
    return emitter;
  }
  async pty(uri: string, cols: number, rows: number): Promise<WorkspacePty> {
    const cwd = remotePath(uri);
    const directory =
      cwd.path === "/~"
        ? '"$HOME"'
        : cwd.path.startsWith("/~/")
          ? '"$HOME"/' + shellQuote(cwd.path.slice(3))
          : shellQuote(cwd.path);
    const { channel: stream, connection } = await this.channel(
      cwd.profileId,
      `cd -- ${directory} && exec "\${SHELL:-/bin/sh}" -l`,
      { pty: { term: "xterm-256color", cols, rows } },
    );
    const events = new EventEmitter();
    const activeConnection = () => this.connections.get(cwd.profileId) === connection;
    let exitCode = 255;
    stream.setEncoding("utf8");
    stream.on("data", (data: string) => events.emit("data", data));
    stream.on("exit", (code: number) => {
      exitCode = code ?? 255;
    });
    stream.on("close", () => events.emit("exit", { exitCode }));
    stream.on("error", () => stream.close());
    const subscribe = (name: string, listener: (...args: any[]) => void) => {
      events.on(name, listener);
      return {
        dispose: () => {
          events.off(name, listener);
        },
      };
    };
    return {
      pid: 0,
      cols,
      rows,
      write: (data) => {
        stream.write(data);
      },
      resize: (width, height) => stream.setWindow(height, width, 0, 0),
      remoteConnection: () => activeConnection() ? (connection.identity ??= {}) : undefined,
      forwardLoopback: (target, signal) => {
        signal.throwIfAborted();
        if (!activeConnection())
          throw new Error("The terminal's SSH connection has closed");
        connection.browserForwards ??= new BrowserLoopbackForwards(connection.client);
        return connection.browserForwards.open(target, signal);
      },
      kill: () => stream.close(),
      onData: (listener) => subscribe("data", listener),
      onExit: (listener) => subscribe("exit", listener),
    };
  }
  dispose() {
    this.disposed = true;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const controller of this.attempts.values()) controller.abort();
    for (const id of this.connections.keys()) this.disconnect(id);
    this.secrets.clear();
  }
  async close() {
    const connecting = [...this.connecting.values()];
    this.dispose();
    await Promise.allSettled(connecting);
    await this.queue;
    this.listeners.clear();
  }
}
