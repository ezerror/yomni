import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { McpOAuth } from "../src/mcp-oauth";

it("completes PKCE login, persists credentials, refreshes and clears them", async () => {
  const root = await mkdtemp(join(tmpdir(), "mcp-oauth-"));
  let base = "";
  const grants: URLSearchParams[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/.well-known/oauth-authorization-server")) {
      res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: base + "/authorize",
          token_endpoint: base + "/token",
          registration_endpoint: base + "/register",
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
    } else if (req.url === "/register") {
      let body = "";
      for await (const chunk of req) body += chunk;
      res.end(
        JSON.stringify({ ...JSON.parse(body), client_id: "registered-client" }),
      );
    } else if (req.url === "/token") {
      let body = "";
      for await (const chunk of req) body += chunk;
      grants.push(new URLSearchParams(body));
      res.end(
        JSON.stringify({
          access_token: "secret-access-" + grants.length,
          refresh_token: "secret-refresh",
          token_type: "Bearer",
          expires_in: 3600,
        }),
      );
    } else res.writeHead(404).end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const file = join(root, "credentials.json");
  const codec = {
    encrypt: async (value: string) => Buffer.from(value).toString("base64"),
    decrypt: async (value: string) => Buffer.from(value, "base64").toString(),
  };
  const config = {
    id: "oauth",
    name: "OAuth",
    url: base + "/mcp",
    oauth: { clientId: "public-client" },
  };
  let callback = "";
  const manager = new McpOAuth(file, codec, async (url) => {
    const params = new URL(url).searchParams;
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toBeTruthy();
    callback = params.get("redirect_uri")!;
    expect((await fetch(callback + "?state=wrong&code=test")).status).toBe(400);
    await fetch(callback + "?state=" + params.get("state") + "&code=test");
  });
  try {
    await manager.login(config, new AbortController().signal);
    expect(grants[0]?.get("code_verifier")).toBeTruthy();
    expect(await manager.state(config)).toBe("signed-in");
    expect(await readFile(file, "utf8")).not.toContain("secret-access");
    const restored = new McpOAuth(file, codec, async () => {
      throw new Error("Unexpected browser");
    });
    const provider = await restored.provider(config);
    expect((await provider.tokens())?.access_token).toBe("secret-access-1");
    await auth(provider, { serverUrl: config.url });
    expect(grants.at(-1)?.get("grant_type")).toBe("refresh_token");
    await restored.clear(config.id);
    expect(await restored.state(config)).toBe("signed-out");
    await expect(
      provider.saveTokens!({ access_token: "stale", token_type: "Bearer" }),
    ).rejects.toThrow("cancelled");
    await expect(fetch(callback)).rejects.toThrow();
    await restored.close();
    const dynamic = { ...config, id: "dynamic", oauth: {} };
    await manager.login(dynamic, new AbortController().signal);
    expect(grants.at(-1)?.get("client_id")).toBe("registered-client");
    let opened!: () => void;
    const opening = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const cancelled = new McpOAuth(file, codec, async () => {
      opened();
    });
    const login = cancelled.login(config, new AbortController().signal);
    const failure = expect(login).rejects.toThrow("cancelled");
    await opening;
    cancelled.cancel(config.id);
    await failure;
    expect(await cancelled.state(config)).toBe("signed-out");
    await cancelled.close();
  } finally {
    await manager.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
