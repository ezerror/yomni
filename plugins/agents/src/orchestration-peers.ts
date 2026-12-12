import { randomBytes, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connect, createServer, type Server, type TLSSocket } from "node:tls";

export interface TeamScope {
  projectId: string;
  sessionId: string;
}
interface Peer extends TeamScope {
  id: string;
  name: string;
  host: string;
  port: number;
  grant: string;
  secret: string;
}
interface Grant extends TeamScope {
  id: string;
  name: string;
  port: number;
  secret: string;
}
export type PeerCall =
  | { op: "hello" }
  | {
      op: "submit";
      dispatchId: string;
      title: string;
      spec: string;
      roleId: string;
      worktree: "current" | "new";
      mode: "chat" | "terminal";
    }
  | { op: "status" | "stop"; dispatchId: string; after?: number }
  | { op: "transcript"; dispatchId: string }
  | {
      op: "answer" | "message";
      dispatchId: string;
      messageId: string;
      body: string;
    };
export type PeerHandler = (
  scope: TeamScope,
  grant: string,
  call: PeerCall,
) => Promise<unknown>;
export type PairAction =
  | { type: "invite"; name: string; host: string; port: number }
  | { type: "connect"; name: string; invitation: string }
  | { type: "revoke" | "remove"; id: string };

const protocol = "yomni-orchestration/1";
const tlsOptions = {
  minVersion: "TLSv1.2" as const,
  maxVersion: "TLSv1.2" as const,
  ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
};
const maxFrame = 1024 * 1024;
const identity = /^[a-zA-Z0-9_-]{1,160}$/;

function field(value: unknown, max: number): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= max
  );
}
function endpoint(host: unknown, port: unknown) {
  if (
    !field(host, 253) ||
    !/^[a-zA-Z0-9:.%-]+$/.test(host) ||
    !Number.isInteger(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  )
    throw new Error("Enter a reachable hostname and port.");
}
function validateCall(raw: unknown): PeerCall {
  if (!raw || typeof raw !== "object") throw new Error("Invalid request");
  const c = raw as Record<string, unknown>;
  if (c.op === "hello") return { op: "hello" };
  if (typeof c.dispatchId !== "string" || !identity.test(c.dispatchId))
    throw new Error("Invalid dispatch");
  const dispatchId = c.dispatchId;
  if (c.op === "stop" || c.op === "status") {
    if (
      c.after !== undefined &&
      (!Number.isSafeInteger(c.after) || Number(c.after) < 0)
    )
      throw new Error("Invalid message cursor");
    return { op: c.op, dispatchId, after: Number(c.after ?? 0) };
  }
  if (c.op === "transcript") return { op: c.op, dispatchId };
  if (
    (c.op === "answer" || c.op === "message") &&
    field(c.messageId, 160) &&
    field(c.body, 32000)
  )
    return { op: c.op, dispatchId, messageId: c.messageId, body: c.body };
  if (
    c.op === "submit" &&
    field(c.title, 240) &&
    field(c.spec, 132000) &&
    field(c.roleId, 160) &&
    (c.mode === "chat" || c.mode === "terminal") &&
    (c.worktree === "current" || c.worktree === "new")
  )
    return {
      op: "submit",
      dispatchId,
      title: c.title,
      spec: c.spec,
      roleId: c.roleId,
      mode: c.mode,
      worktree: c.worktree,
    };
  throw new Error("Invalid orchestration request");
}

/** One length-prefixed JSON message in each direction. TLS authenticates the invitation on both ends. */
function receive(socket: TLSSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let length = 0;
    let expected = -1;
    const header = Buffer.alloc(4);
    let payload: Buffer;
    const finish = (error?: Error, value?: unknown) => {
      socket.off("data", data).off("error", failure).off("close", closed);
      if (error) reject(error);
      else resolve(value);
    };
    const failure = (error: Error) => finish(error);
    const closed = () =>
      finish(new Error("Connection closed before the reply."));
    const data = (chunk: Buffer) => {
      let offset = 0;
      if (expected < 0) {
        offset = chunk.copy(header, length, 0, 4 - length);
        length += offset;
        if (length < 4) return;
        expected = header.readUInt32BE();
        if (!expected || expected > maxFrame)
          return failure(new Error("Invalid message size"));
        payload = Buffer.alloc(expected);
        length = 0;
      }
      if (chunk.length - offset > expected - length)
        return failure(new Error("Unexpected extra data"));
      length += chunk.copy(payload, length, offset);
      if (length === expected) {
        try {
          finish(undefined, JSON.parse(payload.toString("utf8")));
        } catch {
          failure(new Error("Invalid response"));
        }
      }
    };
    socket.on("data", data).once("error", failure).once("close", closed);
  });
}
function send(socket: TLSSocket, value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > maxFrame) throw new Error("Message too large");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  socket.write(Buffer.concat([header, body]));
}
const invitationPrefix = "yomni-pair-v1.";
function decodeInvitation(text: string) {
  if (!field(text, 2048) || !text.startsWith(invitationPrefix))
    throw new Error("Enter a Yomni pairing invitation.");
  try {
    const { host, port, grant, secret } = JSON.parse(
      Buffer.from(text.slice(invitationPrefix.length), "base64url").toString(
        "utf8",
      ),
    );
    endpoint(host, port);
    if (
      typeof grant !== "string" ||
      !identity.test(grant) ||
      typeof secret !== "string" ||
      !/^[a-f0-9]{64}$/.test(secret)
    )
      throw new Error();
    return { host: host as string, port: port as number, grant, secret };
  } catch {
    throw new Error("Enter a valid Yomni pairing invitation.");
  }
}

export class OrchestrationPeers {
  private db!: DatabaseSync;
  private readonly listeners = new Map<number, Promise<Server>>();
  private readonly sockets = new Set<TLSSocket>();
  private closed = false;
  private readonly directory: string;
  private readonly handle: PeerHandler;
  constructor(directory: string, handle: PeerHandler) {
    this.directory = directory;
    this.handle = handle;
  }

  async load() {
    await mkdir(this.directory, { recursive: true });
    this.db = new DatabaseSync(
      join(this.directory, "orchestration-peers.sqlite"),
    );
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, projectId TEXT, sessionId TEXT, name TEXT, port INTEGER, secret TEXT);
      CREATE TABLE IF NOT EXISTS peers (id TEXT PRIMARY KEY, projectId TEXT, sessionId TEXT, name TEXT, host TEXT, port INTEGER, grant TEXT, secret TEXT, roles TEXT, UNIQUE(projectId,sessionId,grant));`);
    await Promise.all(
      this.db
        .prepare("SELECT DISTINCT port FROM grants")
        .all()
        .map((row) =>
          this.listen(Number(row.port)).catch(() =>
            console.warn(
              "Could not open a configured orchestration port",
              row.port,
            ),
          ),
        ),
    );
  }
  view(scope: TeamScope) {
    const rows = (table: "peers" | "grants") =>
      this.db
        .prepare(
          `SELECT id,name FROM ${table} WHERE projectId=? AND sessionId=? ORDER BY name,id`,
        )
        .all(scope.projectId, scope.sessionId)
        .map((row) => ({ id: String(row.id), name: String(row.name) }));
    const peers = this.db
      .prepare(
        "SELECT id,name,roles FROM peers WHERE projectId=? AND sessionId=? ORDER BY name,id",
      )
      .all(scope.projectId, scope.sessionId)
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        roles: JSON.parse(String(row.roles)) as { id: string; name: string }[],
      }));
    return { peers, grants: rows("grants") };
  }
  async pair(scope: TeamScope, action: PairAction) {
    const { projectId, sessionId } = scope;
    if (action.type === "invite" || action.type === "connect") {
      if (!field(action.name, 120)) throw new Error("Enter a machine name.");
      if (action.type === "invite") {
        endpoint(action.host, action.port);
        await this.listen(action.port);
        const grant = randomUUID(),
          secret = randomBytes(32).toString("hex");
        this.db
          .prepare("INSERT INTO grants VALUES (?,?,?,?,?,?)")
          .run(
            grant,
            projectId,
            sessionId,
            action.name.trim(),
            action.port,
            secret,
          );
        const invitation =
          invitationPrefix +
          Buffer.from(
            JSON.stringify({
              host: action.host,
              port: action.port,
              grant,
              secret,
            }),
          ).toString("base64url");
        return { ...this.view(scope), invitation };
      }
      const peer = decodeInvitation(action.invitation.trim());
      const hello = (await this.exchange(peer, { op: "hello" })) as {
        roles?: { id: string; name: string }[];
      };
      if (
        !Array.isArray(hello?.roles) ||
        !hello.roles.every((r) => field(r?.id, 160) && field(r?.name, 240))
      )
        throw new Error("Choose a team on the receiving machine.");
      this.db
        .prepare(
          "INSERT INTO peers VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(projectId,sessionId,grant) DO UPDATE SET name=excluded.name, host=excluded.host, port=excluded.port, secret=excluded.secret, roles=excluded.roles",
        )
        .run(
          randomUUID(),
          projectId,
          sessionId,
          action.name.trim(),
          peer.host,
          peer.port,
          peer.grant,
          peer.secret,
          JSON.stringify(hello.roles.map(({ id, name }) => ({ id, name }))),
        );
    } else if (action.type === "revoke") {
      const row = this.db
        .prepare(
          "DELETE FROM grants WHERE projectId=? AND sessionId=? AND id=? RETURNING port",
        )
        .get(projectId, sessionId, action.id);
      if (
        row &&
        !this.db.prepare("SELECT id FROM grants WHERE port=?").get(row.port)
      ) {
        const server = this.listeners.get(Number(row.port));
        this.listeners.delete(Number(row.port));
        (await server)?.close();
      }
    } else if (action.type === "remove") {
      this.db
        .prepare("DELETE FROM peers WHERE projectId=? AND sessionId=? AND id=?")
        .run(projectId, sessionId, action.id);
    } else throw new Error("Unknown pairing action");
    return this.view(scope);
  }
  async call(scope: TeamScope, id: string, request: PeerCall) {
    const peer = this.db
      .prepare("SELECT * FROM peers WHERE projectId=? AND sessionId=? AND id=?")
      .get(scope.projectId, scope.sessionId, id) as unknown as Peer | undefined;
    if (!peer) throw new Error("The paired machine is unavailable.");
    return this.exchange(peer, request);
  }
  private track(socket: TLSSocket) {
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setTimeout(12000, () =>
      socket.destroy(new Error("Pair connection timed out")),
    );
  }
  private async exchange(
    peer: Pick<Peer, "host" | "port" | "grant" | "secret">,
    request: PeerCall,
  ) {
    if (this.closed) throw new Error("Orchestration is closed.");
    const socket = connect({
      ...tlsOptions,
      host: peer.host,
      port: peer.port,
      // PSK peers authenticate in the TLS handshake without an X.509 certificate.
      rejectUnauthorized: false,
      pskCallback: () => ({
        identity: peer.grant,
        psk: Buffer.from(peer.secret, "hex"),
      }),
    });
    this.track(socket);
    const reply = receive(socket);
    socket.once("secureConnect", () => send(socket, { protocol, request }));
    try {
      const envelope = (await reply) as {
        protocol: string;
        ok: boolean;
        value?: unknown;
      };
      if (envelope?.protocol !== protocol || !envelope.ok)
        throw new Error("The paired machine could not accept this request.");
      return envelope.value;
    } finally {
      socket.destroy();
    }
  }
  private listen(port: number) {
    const existing = this.listeners.get(port);
    if (existing) return existing;
    const identities = new WeakMap<TLSSocket, string>();
    const grantFor = (id: string) =>
      this.db
        .prepare("SELECT * FROM grants WHERE id=? AND port=?")
        .get(id, port) as unknown as Grant | undefined;
    const opening = new Promise<Server>((resolve, reject) => {
      const server = createServer(
        {
          ...tlsOptions,
          handshakeTimeout: 8000,
          pskCallback: (socket, id) => {
            if (this.closed || !identity.test(id)) return null;
            const grant = grantFor(id);
            if (!grant) return null;
            identities.set(socket, id);
            return Buffer.from(grant.secret, "hex");
          },
        },
        (socket) => {
          this.track(socket);
          void (async () => {
            const envelope = (await receive(socket)) as {
              protocol: string;
              request: unknown;
            };
            const grant =
              !this.closed && grantFor(identities.get(socket) ?? "");
            if (!grant || envelope?.protocol !== protocol)
              throw new Error("Pairing unavailable");
            const request = validateCall(envelope.request);
            const value = await this.handle(
              { projectId: grant.projectId, sessionId: grant.sessionId },
              grant.id,
              request,
            );
            send(socket, { protocol, ok: true, value });
          })()
            .catch(() => {
              if (!socket.destroyed) send(socket, { protocol, ok: false });
            })
            .finally(() => socket.end());
        },
      );
      server.once("error", reject);
      server.listen(port, () => {
        server.unref();
        resolve(server);
      });
    });
    this.listeners.set(port, opening);
    void opening.catch(() => this.listeners.delete(port));
    return opening;
  }
  async close() {
    this.closed = true;
    for (const socket of this.sockets) socket.destroy();
    for (const pending of this.listeners.values())
      (await pending.catch(() => undefined))?.close();
    this.listeners.clear();
    this.db.close();
  }
}
