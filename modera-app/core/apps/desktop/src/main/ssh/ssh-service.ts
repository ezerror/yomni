import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import ssh2, {
  type Client,
  type ClientChannel,
  type ConnectConfig,
  type ExecOptions,
} from "ssh2";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { SshProfile, SshProfileInput } from "@modera/contracts";
import type {
  RemoteWorkspaceTransport,
  WorkspacePty,
} from "@modera/plugin-sdk/workspace-transport";
import { remotePath } from "@modera/plugin-sdk/workspace-path";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { remoteFileAgent } from "./remote-file-agent";
import { RemoteFiles } from "./remote-files";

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
  jump?: Client;
  files?: Promise<RemoteFiles>;
  channels: Set<ClientChannel>;
}
export const shellQuote = (value: string): string =>
  "'" + value.replaceAll("'", "'\\''") + "'";
const expandHome = (path: string): string =>
  path.startsWith("~/") || path.startsWith("~\\")
    ? join(homedir(), path.slice(2))
    : path;
const { Client: SshClient } = ssh2;

export class SshService implements RemoteWorkspaceTransport {
  private catalog: Catalog = { profiles: [], hostKeys: {} };
  private connections = new Map<string, Connection>();
  private connecting = new Map<string, Promise<Connection>>();
  private secrets = new Map<string, string>();
  private errors = new Map<string, string>();
  private queue = Promise.resolve();
  private disposed = false;
  constructor(
    private filePath: string,
    private codec: {
      encrypt(value: string): string;
      decrypt(value: string): string;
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
      status: this.connecting.has(profile.id)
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
        ? this.codec.encrypt(secret)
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
    if (secret) this.secrets.set(id, secret);
    else if (!sameIdentity) this.secrets.delete(id);
    return this.list().find((item) => item.id === id)!;
  }
  async remove(id: string) {
    if (this.connecting.has(id))
      throw new Error("Wait for the SSH connection attempt to finish");
    await this.mutate((catalog) => {
      catalog.profiles = catalog.profiles.filter((item) => item.id !== id);
    });
    this.disconnect(id);
    this.secrets.delete(id);
  }
  disconnect(id: string) {
    const connection = this.connections.get(id);
    if (connection) {
      this.connections.delete(id);
      for (const channel of connection.channels) channel.close();
      connection.client.end();
      connection.jump?.end();
    }
    this.errors.delete(id);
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
    for (const line of stdout.split(/\r?\n/)) {
      const space = line.indexOf(" ");
      if (space > 0 && !fields.has(line.slice(0, space)))
        fields.set(line.slice(0, space), line.slice(space + 1));
    }
    const identity = fields.get("identityfile");
    const key =
      identity &&
      identity !== "none" &&
      (await readFile(expandHome(identity)).then(
        () => true,
        () => false,
      ))
        ? expandHome(identity)
        : undefined;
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
    if (secret !== undefined) this.secrets.set(id, secret);
    await this.connection(id);
  }
  private async connection(id: string): Promise<Connection> {
    if (this.disposed) throw new Error("SSH service closed");
    const existing = this.connections.get(id);
    if (existing) return existing;
    const pending = this.connecting.get(id);
    if (pending) return pending;
    const operation = this.open(this.profile(id));
    this.connecting.set(id, operation);
    try {
      const connection = await operation;
      if (this.disposed) {
        connection.client.end();
        connection.jump?.end();
        throw new Error("SSH service closed");
      }
      this.connections.set(id, connection);
      this.errors.delete(id);
      connection.client.once("close", () => {
        if (this.connections.get(id) === connection) {
          this.connections.delete(id);
          this.errors.set(id, "连接已断开，可重新连接");
        }
        connection.jump?.end();
      });
      return connection;
    } catch (error) {
      this.errors.set(id, "连接失败，请检查网络、主机密钥和认证信息");
      throw error;
    } finally {
      this.connecting.delete(id);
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
  ): Promise<Client> {
    const base = await this.options(profile);
    const address = `[${profile.host}]:${profile.port}`;
    let candidate: string | undefined;
    const pinned = this.catalog.hostKeys[address];
    const client = await new Promise<Client>((resolve, reject) => {
      const client = new SshClient();
      client.once("ready", () => resolve(client));
      client.on("error", (error) => {
        client.end();
        reject(error);
      });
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
          if (candidate === pinned) {
            verify(true);
            return;
          }
          void this.trustHost(address, candidate, pinned)
            .then(verify)
            .catch(() => verify(false));
        },
      });
    });
    if (candidate && candidate !== pinned)
      await this.mutate((catalog) => {
        catalog.hostKeys[address] = candidate!;
      }).catch((error) => {
        client.end();
        throw error;
      });
    return client;
  }
  private async open(profile: StoredProfile): Promise<Connection> {
    const secret =
      this.secrets.get(profile.id) ??
      (profile.encryptedSecret
        ? this.codec.decrypt(profile.encryptedSecret)
        : undefined);
    let jump: Client | undefined;
    try {
      if (!profile.jumpHost)
        return {
          client: await this.verified({
            ...profile,
            ...(secret !== undefined ? { secret } : {}),
          }),
          channels: new Set(),
        };
      if (profile.jumpHost.includes(","))
        throw new Error("Only one jump host is supported");
      const jumpProfile = await this.importConfig(profile.jumpHost);
      if (jumpProfile.jumpHost)
        throw new Error("Nested jump hosts are unsupported");
      jump = await this.verified(jumpProfile);
      const sock = await new Promise<ClientChannel>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("SSH 跳板机转发超时")),
          20000,
        );
        jump!.forwardOut(
          "127.0.0.1",
          0,
          profile.host,
          profile.port,
          (error, stream) => {
            clearTimeout(timer);
            error ? reject(error) : resolve(stream);
          },
        );
      });
      return {
        client: await this.verified(
          { ...profile, ...(secret !== undefined ? { secret } : {}) },
          sock,
        ),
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
  ): Promise<ClientChannel> {
    const connection = await this.connection(id);
    const execOptions = {
      ...options,
      agentForward: this.profile(id).forwardAgent === true,
    };
    const channel = await new Promise<ClientChannel>((resolve, reject) =>
      connection.client.exec(command, execOptions, (error, channel) =>
        error ? reject(error) : resolve(channel),
      ),
    );
    connection.channels.add(channel);
    channel.once("close", () => connection.channels.delete(channel));
    return channel;
  }
  private async files(id: string): Promise<RemoteFiles> {
    const connection = await this.connection(id);
    if (!connection.files) {
      connection.files = this.channel(
        id,
        `node -e ${shellQuote(remoteFileAgent)}`,
      )
        .then(
          (channel) =>
            new Promise<RemoteFiles>((resolve, reject) => {
              let ready = "",
                stderr = "";
              const timer = setTimeout(() => {
                cleanup();
                channel.close();
                reject(
                  new Error(
                    "远程文件服务启动超时；请确认服务器安装了 Node.js 18 或更新版本",
                  ),
                );
              }, 15000);
              const cleanup = () => {
                clearTimeout(timer);
                channel.removeListener("data", data);
                channel.removeListener("close", close);
              };
              const close = () => {
                cleanup();
                reject(
                  new Error(
                    `远程文件服务不可用，请安装 Node.js 18 或更新版本：${stderr.slice(0, 500)}`,
                  ),
                );
              };
              const data = (chunk: Buffer) => {
                ready += chunk.toString();
                if (!ready.includes("\n")) return;
                cleanup();
                try {
                  const message = JSON.parse(ready.trim());
                  if (
                    !message.ready ||
                    message.platform === "win32" ||
                    Number(String(message.nodeVersion).split(".")[0]) < 18
                  )
                    throw new Error(
                      "完整 SSH 工作区目前要求 Linux/macOS 服务器和 Node.js 18+",
                    );
                  if (
                    typeof message.home !== "string" ||
                    !message.home.startsWith("/")
                  )
                    throw new Error("Invalid remote home directory");
                  resolve(
                    new RemoteFiles(channel, id, message.home, () => {
                      delete connection.files;
                    }),
                  );
                } catch (error) {
                  channel.close();
                  reject(error);
                }
              };
              channel.stderr.on("data", (chunk: Buffer) => {
                stderr = (stderr + chunk.toString()).slice(0, 1000);
              });
              channel.on("data", data);
              channel.once("close", close);
            }),
        )
        .catch((error) => {
          delete connection.files;
          throw error;
        });
    }
    return connection.files;
  }
  async file(operation: string, args: unknown[]): Promise<unknown> {
    const uri = args.find(
      (arg) => typeof arg === "string" && arg.startsWith("ssh://"),
    );
    if (typeof uri !== "string") throw new Error("Remote file path required");
    return (await this.files(remotePath(uri).profileId)).file(operation, args);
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
      moderaRemote: true,
    });
    let channel: ClientChannel | undefined,
      stopped = false,
      finished = false;
    const finish = (code: number | null, signal: string | null = null) => {
      if (finished) return;
      finished = true;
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
    emitter.kill = () => {
      if (finished) return false;
      stopped = true;
      Object.assign(emitter, { killed: true });
      channel?.signal("TERM");
      channel?.close();
      finish(null, "SIGTERM");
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
    const command = `cd -- ${shellQuote(cwd.path)} && exec ${env.length ? "env " + env.join(" ") + " " : ""}${shellQuote(executable)} ${args.map(shellQuote).join(" ")}`;
    options.signal?.addEventListener("abort", cancel, { once: true });
    void this.channel(cwd.profileId, command)
      .then((stream) => {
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
        stdin.pipe(stream);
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
    const stream = await this.channel(
      cwd.profileId,
      `cd -- ${shellQuote(cwd.path)} && exec "\${SHELL:-/bin/sh}" -l`,
      { pty: { term: "xterm-256color", cols, rows } },
    );
    const events = new EventEmitter();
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
      kill: () => stream.close(),
      onData: (listener) => subscribe("data", listener),
      onExit: (listener) => subscribe("exit", listener),
    };
  }
  dispose() {
    this.disposed = true;
    for (const id of this.connections.keys()) this.disconnect(id);
    this.secrets.clear();
  }
}
