import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { samePluginApproval, type PluginManifest } from "@modera/contracts";
import { localPluginSource } from "./local-plugin-source";
import { readPackageTree, treeDigest } from "./plugin-package";
import type { PluginService } from "./plugin-service";

/** Loopback-only development transport. Production must never create this listener. */
export async function startDevelopmentBridge(options: {
  directory: string;
  plugins: PluginService;
  confirm: (manifests: readonly PluginManifest[]) => Promise<boolean>;
  reload: (ids: readonly string[]) => void;
}) {
  const token = randomBytes(32).toString("hex");
  const sessionId = randomUUID();
  const approvals = new Map<string, PluginManifest>();
  const launch = process.env.MODERA_DEV_SESSION_ID;
  const approvalsFile =
    launch && /^[a-zA-Z0-9-]{1,80}$/.test(launch)
      ? join(options.directory, `approvals-${launch}.json`)
      : undefined;
  if (approvalsFile) {
    try {
      for (const [key, manifest] of JSON.parse(
        await readFile(approvalsFile, "utf8"),
      ) as [string, PluginManifest][])
        approvals.set(key, manifest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const leases = new Map<string, number>();
  let queue = Promise.resolve();
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    try {
      if (
        request.headers.origin ||
        request.headers.authorization !== `Bearer ${token}`
      ) {
        response.writeHead(403);
        response.end(
          JSON.stringify({ error: "Unauthorized development client" }),
        );
        return;
      }
      if (request.method === "GET" && request.url === "/status") {
        response.end(
          JSON.stringify({
            sessionId,
            plugins: options.plugins
              .list("")
              .plugins.map((p) => ({
                id: p.manifest.id,
                version: p.manifest.version,
                state: p.state,
              })),
          }),
        );
        return;
      }
      let body = "";
      for await (const chunk of request) {
        body += String(chunk);
        if (Buffer.byteLength(body) > 65536)
          throw new Error("Request too large");
      }
      const input = JSON.parse(body) as {
        clientId: string;
        directories?: string[];
      };
      if (!/^[a-zA-Z0-9-]{1,80}$/.test(input.clientId))
        throw new Error("Invalid client identity");
      if (request.url === "/heartbeat") {
        if (leases.has(input.clientId)) leases.set(input.clientId, Date.now());
        response.end("{}");
        return;
      }
      const operation = queue.then(async () => {
        if (request.method !== "POST") throw new Error("Unsupported method");
        if (request.url === "/detach") {
          await options.plugins.detachDevelopment(input.clientId);
          leases.delete(input.clientId);
          return;
        }
        if (
          request.url !== "/deploy" ||
          !Array.isArray(input.directories) ||
          !input.directories.length ||
          input.directories.length > 32 ||
          input.directories.some((d) => typeof d !== "string")
        )
          throw new Error("Invalid deployment");
        const sources = await Promise.all(
          input.directories.map(async (directory) =>
            localPluginSource(
              directory,
              undefined,
              treeDigest(await readPackageTree(directory)),
            ),
          ),
        );
        const changed = sources.filter((source) => {
          const approved = approvals.get(
            `${input.clientId}:${source.manifest.id}`,
          );
          return !approved || !samePluginApproval(approved, source.manifest);
        });
        if (
          changed.length &&
          !(await options.confirm(changed.map((s) => s.manifest)))
        )
          throw new Error("Development connection declined");
        await options.plugins.deployDevelopment(input.clientId, sources);
        for (const source of sources)
          approvals.set(
            `${input.clientId}:${source.manifest.id}`,
            source.manifest,
          );
        if (approvalsFile)
          await writeFile(approvalsFile, JSON.stringify([...approvals]), {
            mode: 0o600,
          });
        leases.set(input.clientId, Date.now());
        options.reload(sources.map((s) => s.manifest.id));
      });
      queue = operation.catch(() => {});
      await operation;
      response.end("{}");
    } catch (error) {
      response.writeHead(400);
      response.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Development listener unavailable");
  await mkdir(options.directory, { recursive: true });
  const descriptor = join(options.directory, "session.json");
  await writeFile(
    descriptor,
    JSON.stringify({
      url: `http://127.0.0.1:${address.port}`,
      token,
      sessionId,
    }),
    { mode: 0o600 },
  );
  const timer = setInterval(() => {
    for (const [owner, time] of leases)
      if (Date.now() - time > 30000) {
        queue = queue
          .then(async () => {
            const lastSeen = leases.get(owner);
            if (lastSeen !== undefined && Date.now() - lastSeen > 30000) {
              leases.delete(owner);
              await options.plugins.detachDevelopment(owner);
            }
          })
          .catch(console.error);
      }
  }, 5000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    server.close();
    await unlink(descriptor).catch(() => {});
  };
}
