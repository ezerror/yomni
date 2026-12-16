import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { receive, send, type PtyRequest, type PtyTicket } from "./pty-protocol";

export function endpoint({ id }: PtyTicket) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid terminal endpoint");
  const name = "yomni-pty-" + id;
  if (process.platform === "win32") return "\\\\.\\pipe\\" + name;
  const path = join(tmpdir(), name);
  return Buffer.byteLength(path) < 100 ? path : join("/tmp", name);
}

export function proof(
  ticket: PtyTicket,
  challenge: string,
  role: "host" | "worker",
) {
  return createHmac("sha256", ticket.secret)
    .update(["yomni-pty-v1", role, ticket.id, challenge].join("/"))
    .digest("hex");
}

/** Private pipe / Unix domain socket for exactly one retained PTY. The
 * endpoint never accepts launch parameters or an executable. */
export async function listenForReattach(
  ticket: PtyTicket,
  admit: (stream: Socket) => boolean,
) {
  const pending = new Set<Socket>();
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    if (pending.size >= 4) return socket.destroy();
    pending.add(socket);
    socket.once("close", () => pending.delete(socket));
    socket.setTimeout(3000, () => socket.destroy());
    const challenge = randomBytes(32).toString("hex");
    const expected = Buffer.from(proof(ticket, challenge, "host"));
    const off = receive<PtyRequest>(
      socket,
      (request) => {
        if (!pending.delete(socket)) return;
        off();
        socket.setTimeout(0);
        if (
          request?.type !== "claim" ||
          typeof request.proof !== "string" ||
          Buffer.byteLength(request.proof) !== expected.length ||
          !timingSafeEqual(Buffer.from(request.proof), expected)
        )
          return socket.destroy();
        if (!admit(socket))
          socket.end(
            JSON.stringify({
              type: "failure",
              message: "Terminal is already connected",
              code: "EBUSY",
            }) + "\n",
          );
      },
      () => socket.destroy(),
    );
    send(socket, {
      type: "hello",
      challenge,
      proof: proof(ticket, challenge, "worker"),
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint(ticket), () => {
      server.off("error", reject);
      resolve();
    });
  });
  const close = () => {
    for (const client of pending) client.destroy();
    pending.clear();
    if (server.listening) server.close();
  };
  server.on("error", close);
  return close;
}
